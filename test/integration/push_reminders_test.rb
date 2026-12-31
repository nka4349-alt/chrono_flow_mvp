# frozen_string_literal: true

require 'test_helper'

class PushRemindersTest < ActionDispatch::IntegrationTest
  URL = '/api/push_subscription'
  VAPID_VARS = %w[WEB_PUSH_PUBLIC_KEY WEB_PUSH_PRIVATE_KEY WEB_PUSH_SUBJECT].freeze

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
    @previous = ENV.to_h.slice(*VAPID_VARS)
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
    VAPID_VARS.each { |name| ENV[name] = @previous[name] }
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
    wire = WebPush::Request.new(message: request[:message], subscription: @subscription, vapid: request[:vapid])
    assert wire.headers.fetch('Authorization').start_with?('vapid ')
    assert_equal 'aes128gcm', wire.headers.fetch('Content-Encoding')
    refute_includes wire.body.b, request[:message].b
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
