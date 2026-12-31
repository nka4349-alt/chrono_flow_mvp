# frozen_string_literal: true

require 'test_helper'

class PushRemindersTest < ActionDispatch::IntegrationTest
  URL = '/api/push_subscription'
  PUSH_ENV = %w[WEB_PUSH_PUBLIC_KEY WEB_PUSH_PRIVATE_KEY WEB_PUSH_SUBJECT RENDER_EXTERNAL_URL].freeze

  class FakeTransport
    attr_reader :requests
    attr_accessor :failure

    def initialize
      @requests = []
    end

    def payload_send(**request)
      @requests << request
      raise failure if failure
    end
  end

  setup do
    @previous = ENV.to_h.slice(*PUSH_ENV)
    key = WebPush.generate_key
    ENV.update('WEB_PUSH_PUBLIC_KEY' => key.public_key, 'WEB_PUSH_PRIVATE_KEY' => key.private_key,
      'WEB_PUSH_SUBJECT' => 'mailto:synthetic@example.invalid')
    @user = make_user
    @other = make_user
    login(@user)
    @transport = FakeTransport.new
    @subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/#{SecureRandom.hex}",
      keys: { p256dh: WebPush.generate_key.public_key, auth: WebPush.encode64(SecureRandom.random_bytes(16)) } }
    @at = Time.zone.local(2027, 1, 2, 14)
    travel_to @at - 30.minutes
    @event = @user.created_events.create!(title: 'Synthetic meeting', start_at: @at, end_at: @at + 1.hour)
  end

  teardown do
    PUSH_ENV.each { |name| ENV[name] = @previous[name] }
  end

  test 'unconfigured push stays off while due in-app reminders work without opening a page' do
    ENV.delete('WEB_PUSH_PRIVATE_KEY')
    get URL, as: :json
    assert_equal({ 'configured' => false, 'public_key' => nil, 'subscribed' => false }, response.parsed_body)
    post URL, params: { subscription: @subscription }, as: :json
    assert_response :service_unavailable
    create_reminder
    travel_to @at - 10.minutes
    assert_difference('Notification.count', 1) { dispatch }
    assert_empty @transport.requests
    assert_empty PushDelivery.all
  end

  test 'opt in, no plaintext storage, re-enrolment, removal and logout are device scoped' do
    2.times { subscribe }
    assert_equal 1, PushSubscription.count
    record = PushSubscription.sole
    refute_includes record.encrypted_subscription, @subscription[:endpoint]
    assert_equal @subscription[:endpoint], record.credentials[:endpoint]
    get URL, as: :json
    assert response.parsed_body['configured']
    assert response.parsed_body['subscribed']
    refute_includes response.body, ENV.fetch('WEB_PUSH_PRIVATE_KEY')
    refute_includes response.body, @subscription[:endpoint]
    other_device = PushSubscription.register!(@user, @subscription.merge(endpoint: @subscription[:endpoint] + '2'), previous_id: nil)
    delete URL, as: :json
    assert_equal [other_device.id], PushSubscription.ids
    subscribe
    delete '/logout'
    assert_equal [other_device.id], PushSubscription.ids
    get URL, as: :json
    assert_response :unauthorized
  end

  test 'registration is bounded to known TLS push endpoints and valid subscription material' do
    %w[http://fcm.googleapis.com/fcm/send/id https://example.invalid/push https://web.push.apple.com:1234/id
       https://fcm.googleapis.com/foo https://user@web.push.apple.com/test].each do |url|
      post URL, params: { subscription: @subscription.merge(endpoint: url) }, as: :json
      assert_response 422
    end
    post URL, params: { subscription: @subscription.merge(keys: { p256dh: 'invalid', auth: 'invalid' }) }, as: :json
    assert_response 422
    assert_empty PushSubscription.all
    assert PushSubscription.valid_endpoint?('https://web.push.apple.com/Q')
    assert PushSubscription.valid_endpoint?('https://updates.push.services.mozilla.com/wpush/v2/a')
  end

  test 'browser subscription JSON with unpadded keys and null expiration is accepted' do
    keys = @subscription[:keys].transform_values { |key| key.delete_suffix('==').delete_suffix('=') }
    assert_equal [87, 22], keys.values_at(:p256dh, :auth).map(&:bytesize)
    %w[https://web.push.apple.com/opaque https://fcm.googleapis.com/fcm/send/opaque
       https://fcm.googleapis.com/wp/opaque https://updates.push.services.mozilla.com/wpush/v2/opaque
       https://wns2-test.notify.windows.com/w/?token=opaque].each do |endpoint|
      data = { endpoint: endpoint, expirationTime: nil, keys: keys }
      post URL, params: { subscription: data }, as: :json
      assert_response :ok
      assert_equal({ 'ok' => true }, response.parsed_body)
      assert_equal keys.merge(endpoint: endpoint), @user.push_subscriptions.sole.credentials
    end
  end

  test 'unusable browser endpoints have fixed reasons and leave an existing enrollment intact' do
    subscribe
    original = PushSubscription.sole
    {
      unsupported_provider: %w[https://push.example.invalid/opaque https://web.push.apple.com.example.invalid/opaque],
      unsupported_path: %w[https://fcm.googleapis.com/other/opaque https://updates.push.services.mozilla.com/wrong],
      invalid_endpoint: [nil, '', 'not a URL', 'http://web.push.apple.com/opaque',
        'https://web.push.apple.com:1234/opaque', 'https://user@web.push.apple.com/opaque',
        'https://web.push.apple.com/../opaque', 'https://web.push.apple.com/opaque#fragment']
    }.each do |code, endpoints|
      endpoints.each do |endpoint|
        assert_registration_error code, @subscription.merge(endpoint: endpoint)
        refute PushSubscription.valid_endpoint?(endpoint)
      end
    end
    assert_equal original.id, PushSubscription.sole.id
    assert_equal original.encrypted_subscription, original.reload.encrypted_subscription
    get URL, as: :json
    assert response.parsed_body['subscribed']
  end

  test 'malformed subscription and malformed browser keys are distinguished without exposing input' do
    [nil, {}, 'invalid', [@subscription]].each do |data|
      assert_registration_error :invalid_subscription, data
    end
    keys = @subscription[:keys]
    [nil, {}, 'invalid', [keys], keys.except(:auth), keys.except(:p256dh),
     keys.merge(auth: '!' * 22), keys.merge(p256dh: '!' * 87),
     keys.merge(p256dh: WebPush.encode64("\x04" + "\x00" * 64))].each do |bad_keys|
      assert_registration_error :invalid_keys, @subscription.merge(keys: bad_keys)
    end
    assert_empty PushSubscription.all
  end

  test 'device cap and inactive account have distinct reasons' do
    PushSubscription::MAX_PER_USER.times do |i|
      data = @subscription.merge(endpoint: @subscription[:endpoint] + i.to_s)
      PushSubscription.register!(@user, data, previous_id: nil)
    end
    assert_registration_error :device_limit, @subscription
    @user.update!(status: 'suspended')
    assert_registration_error :inactive_account, @subscription
    assert_equal PushSubscription::MAX_PER_USER, @user.push_subscriptions.count
  end

  test 'a subscription cannot be silently moved to another user' do
    existing = PushSubscription.register!(@other, @subscription, previous_id: nil)
    post URL, params: { subscription: @subscription }, as: :json
    assert_response :conflict
    assert_equal existing.id, PushSubscription.sole.id
    assert_equal @other.id, existing.reload.user_id
  end

  test 'reminder is dispatched once at its deadline even when the app is closed' do
    subscribe
    create_reminder
    dispatch
    assert_empty @transport.requests
    travel_to @at - 10.minutes
    assert_equal 1, dispatch[:sent]
    assert_equal 1, Notification.count
    assert_equal 0, dispatch[:sent]
    get '/api/notifications', as: :json
    assert_equal 1, response.parsed_body['unread_count']
    request = @transport.requests.sole
    assert_equal @subscription[:endpoint], request[:endpoint]
    refute_includes request[:message], @event.title
    assert_equal 600, request[:ttl]
    assert_empty PushDelivery.all
    # Exercise the installed gem's actual encryption + VAPID signing offline.
    wire = WebPush::Request.new(message: request[:message], subscription: @subscription, vapid: request[:vapid],
      urgency: request.fetch(:urgency), ttl: request.fetch(:ttl))
    assert_equal 'high', wire.headers.fetch('Urgency')
    assert wire.headers.fetch('Authorization').start_with?('vapid ')
    assert_equal 'aes128gcm', wire.headers.fetch('Content-Encoding')
    refute_includes wire.body.b, request[:message].b
  end

  test 'only Apple receives a declarative fallback and both platforms keep the same private-safe reminder' do
    ENV['RENDER_EXTERNAL_URL'] = 'https://cf-example.onrender.com/'
    ENV['WEB_PUSH_SUBJECT'] = 'https://contact.example.invalid/private'
    subscribe
    apple = @subscription.merge(endpoint: "https://web.push.apple.com/#{SecureRandom.hex}")
    PushSubscription.register!(@user, apple, previous_id: nil)
    create_reminder
    travel_to @at - 10.minutes
    assert_equal 2, dispatch[:sent]
    by_endpoint = @transport.requests.index_by { |req| req[:endpoint] }
    legacy = { 'title' => 'ChronoFlow', 'body' => '予定のリマインダーがあります', 'tag' => "cf-#{Notification.sole.id}" }
    assert_equal legacy, JSON.parse(by_endpoint.fetch(@subscription[:endpoint])[:message])
    notification = legacy.merge('navigate' => 'https://cf-example.onrender.com/#notifications',
      'silent' => false, 'lang' => 'ja')
    request = by_endpoint.fetch(apple[:endpoint])
    assert_equal legacy.merge('web_push' => 8030, 'notification' => notification), JSON.parse(request[:message])
    wire = WebPush::Request.new(message: request[:message], subscription: apple, vapid: request[:vapid])
    assert_equal 'aes128gcm', wire.headers.fetch('Content-Encoding')
    refute_includes wire.body.b, request[:message].b
  end

  test 'Apple keeps the original worker payload unless the service has a safe Render origin' do
    ENV['WEB_PUSH_SUBJECT'] = 'https://contact.example.invalid/privacy'
    @subscription[:endpoint] = "https://web.push.apple.com/#{SecureRandom.hex}"
    subscribe
    [nil, '', 'not a URL', 'http://cf-example.onrender.com', 'https://cf-example.onrender.com:8000',
     'https://cf-example.onrender.com@other.onrender.com', 'https://cf-example.onrender.com.example.invalid',
     'https://cf-example.onrender.com/other', 'https://cf-example.onrender.com/?token=test',
     'https://cf-example.onrender.com/#fragment'].each_with_index do |origin, index|
      ENV['RENDER_EXTERNAL_URL'] = origin
      @user.event_reminders.create!(event: @event, minutes_before: 20 - index, remind_at: @at - (20 - index).minutes)
      travel_to @at - (20 - index).minutes
      assert_equal 1, dispatch[:sent]
      assert_equal({ 'title' => 'ChronoFlow', 'body' => '予定のリマインダーがあります',
        'tag' => "cf-#{Notification.last.id}" }, JSON.parse(@transport.requests.last[:message]))
    end
  end

  test 'foreground polling can enqueue a push and a lease prevents parallel claims' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    get '/api/notifications', as: :json
    assert_equal 1, PushDelivery.count
    assert PushDelivery.claim
    assert_nil PushDelivery.claim
    travel 61.seconds
    assert_equal 1, dispatch[:sent]
    assert_equal 1, @transport.requests.length
    assert_equal 1, Notification.count
  end

  test 'AI chat returns a confirmation first, then one accepted reminder reaches two opted-in devices' do
    @event.update!(title: '会議')
    @event.event_participants.create!(user: @user, source: :copied)
    subscribe
    PushSubscription.register!(@user, @subscription.merge(endpoint: @subscription[:endpoint] + 'B'), previous_id: nil)
    post '/api/ai_chat/messages', params: { scope: 'home', body: '会議の10分前に通知して' }, as: :json
    assert_response :created
    proposal = response.parsed_body.fetch('recommendations').sole
    assert_equal 'event_reminder', proposal['kind']
    assert_empty EventReminder.all
    assert_empty Notification.all
    2.times do
      post "/api/ai_recommendations/#{proposal.fetch('id')}/accept_copy", as: :json
      assert_response :success
    end
    assert_equal @at - 10.minutes, EventReminder.sole.remind_at
    travel_to @at - 10.minutes
    assert_equal 2, dispatch[:sent]
    assert_equal 1, Notification.count
    assert_equal 2, @transport.requests.map { |req| req[:endpoint] }.uniq.length
    assert_equal 0, dispatch[:sent]
  end

  test 'account deletion removes subscriptions and undelivered pushes' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    EventReminder.deliver_due_for_user!(@user)
    assert_equal 1, PushDelivery.count
    AccountDeletionService.call(@user)
    assert_empty PushDelivery.all
    assert_empty PushSubscription.all
  end

  test 'corrupt or missing configuration degrades to the in-app inbox' do
    ENV['WEB_PUSH_PRIVATE_KEY'] = 'unusable'
    refute PushSubscription.configured?
    get URL, as: :json
    assert_response :success
    refute response.parsed_body['configured']
  end

  test 'a temporary outage retries once without duplicating the in-app reminder' do
    subscribe
    create_reminder
    @transport.failure = Net::ReadTimeout.new
    travel_to @at - 10.minutes
    assert_equal 1, dispatch[:retry]
    assert_equal 0, dispatch[:sent]
    travel 15.seconds
    @transport.failure = nil
    assert_equal 1, dispatch[:sent]
    assert_equal 1, Notification.count
    assert_equal 2, @transport.requests.size
    assert_empty PushDelivery.all
  end

  test 'expired device is removed without losing an in-app reminder' do
    subscribe
    create_reminder
    expired = Net::HTTPGone.new('1.1', '410', 'Gone')
    expired.instance_variable_set(:@read, true)
    @transport.failure = WebPush::ExpiredSubscription.new(expired, 'web.push.apple.com')
    travel_to @at - 10.minutes
    assert_equal 1, dispatch[:expired]
    assert_empty PushSubscription.all
    assert_empty PushDelivery.all
    assert_equal 1, Notification.count
  end

  test 'logout or unsubscribe also removes all unsent deliveries' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    EventReminder.deliver_due_for_user!(@user)
    assert_equal 1, PushDelivery.count
    login(@other)
    assert_empty PushDelivery.all
    dispatch
    assert_empty @transport.requests
  end

  test 'already read or stale notifications have no late push' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    EventReminder.deliver_due_for_user!(@user)
    @user.notifications.sole.update!(read_at: Time.current)
    assert_equal 1, dispatch[:discarded]
    @user.event_reminders.create!(event: @event, minutes_before: 0, remind_at: @at)
    travel_to @at + 11.minutes
    assert_equal 1, dispatch[:discarded]
    assert_empty @transport.requests
  end

  test 'deleted event cannot trigger an already queued push' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    EventReminder.deliver_due_for_user!(@user)
    assert_equal 1, PushDelivery.count
    @event.destroy!
    assert_equal 1, dispatch[:discarded]
    assert_empty @transport.requests
  end

  test 'a service rate limit defers a retry and caps the number of attempts' do
    subscribe
    create_reminder
    travel_to @at - 10.minutes
    slow = Net::HTTPTooManyRequests.new('1.1', '429', 'Too Many Requests')
    slow['Retry-After'] = '45'
    slow.instance_variable_set(:@read, true)
    @transport.failure = WebPush::TooManyRequests.new(slow, 'web.push.apple.com')
    assert_equal 1, dispatch[:retry]
    travel 44.seconds
    assert_equal 0, dispatch[:retry]
    assert_equal 1, @transport.requests.length
    3.times do
      travel 60.seconds
      dispatch
    end
    assert_equal 4, @transport.requests.length
    assert_empty PushDelivery.all
    assert_equal 1, Notification.count
  end

  private

  def assert_registration_error(code, data)
    post URL, params: { subscription: data }, as: :json
    assert_response 422
    assert_equal({ 'error' => 'この端末の通知設定を確認してください', 'code' => code.to_s }, response.parsed_body)
  end

  def make_user
    User.create!(name: 'Test', email: "#{SecureRandom.hex(8)}@example.invalid", password: 'test-password')
  end

  def login(user)
    post '/login', params: { email: user.email, password: 'test-password' }
    assert_response :redirect
  end

  def subscribe
    post URL, params: { subscription: @subscription }, as: :json
    assert_response :success
  end

  def create_reminder
    @user.event_reminders.create!(event: @event, minutes_before: 10, remind_at: @at - 10.minutes)
  end

  def dispatch
    result = ReminderDispatcher.run(transport: @transport)
    assert_equal 0, result[:errors]
    result
  end
end
