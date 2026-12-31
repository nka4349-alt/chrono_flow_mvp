# frozen_string_literal: true

require 'test_helper'
require 'securerandom'

class EventRemindersScheduleTest < ActionDispatch::IntegrationTest
  self.use_transactional_tests = true

  setup do
    @start = Time.zone.local(2027, 1, 2, 14)
    travel_to @start - 2.hours
    @user = create_user
    @event = @user.created_events.create!(title: '会議', start_at: @start, end_at: @start + 1.hour)
    post '/login', params: { email: @user.email, password: 'password123' }
    assert_response :redirect
  end

  test 'manual zero means at start, omitted offset still means thirty minutes' do
    assert_equal @start, add(minutes_before: '0').remind_at
    assert_equal @start - 30.minutes, add.remind_at
    assert_equal @start - 5.minutes, add(minutes_before: '05').remind_at
  end

  test 'bad offsets or invalid absolute times are rejected without fallback' do
    assert_no_difference 'EventReminder.count' do
      [-1, '1x', 1.5, nil, '', true, [1], 2**31].each do |value|
        post reminders_url, params: { minutes_before: value }, as: :json
        assert_response 422
        assert_match(/分/, response.parsed_body.fetch('error'))
      end
      ['invalid', '2027-02-30T12:30:00+09:00', '2027-02-15T25:10', '', nil].each do |value|
        post reminders_url, params: { remind_at: value }, as: :json
        assert_response 422
        assert_match(/日時/, response.parsed_body.fetch('error'))
      end
    end
  end

  test 'delivery is idempotent through repeated polls, re-registration and late cancellation' do
    reminder = add(minutes_before: 10)
    assert_equal reminder.id, add(minutes_before: 10).id
    travel_to @start - 10.minutes - 1.second
    reminder.deliver!
    assert_empty notifications
    travel 1.second
    assert_equal 1, notifications.length
    delivered_at = reminder.reload.delivered_at
    assert reminder.delivered?
    remove(reminder)
    assert add(minutes_before: 10).delivered?
    assert_equal delivered_at, reminder.reload.delivered_at
    assert_equal 1, notifications.length
    assert_equal 1, EventReminder.count
  end

  test 'cancelled or deleted reminders from a stale due scan cannot deliver' do
    stale = add(minutes_before: 10)
    travel_to @start - 10.minutes
    remove(stale)
    stale.deliver!
    assert_empty notifications
    assert add(minutes_before: 10).pending?
    delete "/api/events/#{@event.id}", as: :json
    assert_response :success
    stale.deliver!
    assert_empty notifications
    assert_empty EventReminder.all
  end

  test 'move postpones old due scan and keeps fixed time even when originally equal to an offset' do
    stale = add(minutes_before: 10)
    fixed = add(remind_at: (@start - 30.minutes).iso8601)
    travel_to @start - 10.minutes
    move_to @start + 1.hour
    stale.deliver!
    assert_equal @start + 50.minutes, stale.reload.remind_at
    assert_equal @start - 30.minutes, fixed.reload.remind_at
    assert_equal fixed.remind_at.iso8601, notifications.sole.dig('payload', 'remind_at')
    travel_to @start + 50.minutes
    assert_equal 2, notifications.length
    assert stale.reload.delivered?
  end

  test 'relative reminders can take each others vacated times in either direction' do
    early = add(minutes_before: 20)
    late = add(minutes_before: 10)
    [10, -10].each do |offset|
      move_to @event.start_at + offset.minutes
      assert_equal @event.start_at - 20.minutes, early.reload.remind_at
      assert_equal @event.start_at - 10.minutes, late.reload.remind_at
    end
  end

  test 'fixed reminder collision rejects the entire change without losing another offset' do
    first = add(minutes_before: 15)
    second = add(minutes_before: 5)
    fixed = add(remind_at: @start.iso8601)
    move_to @start + 15.minutes, status: 422
    assert_match(/通知/, response.parsed_body.fetch('error'))
    assert_equal @start, @event.start_at
    assert_equal [@start - 15.minutes, @start - 5.minutes, @start], [first, second, fixed].map { |r| r.reload.remind_at }
  end

  test 'a cancelled slot can be reused but a delivered slot cannot' do
    cancelled = add(minutes_before: 10)
    remove(cancelled)
    add(minutes_before: 20)
    move_to @start + 10.minutes
    assert_equal @start - 10.minutes, EventReminder.pending.sole.remind_at
    travel_to @start - 10.minutes
    assert_equal 1, notifications.length
    add(minutes_before: 5)
    move_to @start - 5.minutes, status: 422
    assert_equal @start + 10.minutes, @event.start_at
    assert_equal 1, EventReminder.delivered.count
    assert_equal 1, notifications.length
  end

  test 'a cancelled slot at the front of an offset chain does not cause a unique-key conflict' do
    remove(add(minutes_before: 5))
    add(minutes_before: 10)
    add(minutes_before: 15)
    move_to @start + 5.minutes
    assert_equal [@start - 10.minutes, @start - 5.minutes], EventReminder.pending.order(:remind_at).pluck(:remind_at)
    assert_equal [15, 10], EventReminder.pending.order(:remind_at).pluck(:minutes_before)
    travel_to @start
    assert_equal 2, notifications.length
  end

  test 'manual and AI must not convert a fixed time to an offset without cancelling it' do
    fixed = add(remind_at: (@start - 10.minutes).iso8601)
    assert_equal 'absolute', fixed.payload['schedule_mode']
    post reminders_url, params: { minutes_before: 10 }, as: :json
    assert_response 422
    approve(ai_proposal(minutes_before: 10), status: 422)
    assert_equal 'absolute', fixed.reload.payload['schedule_mode']
    remove(fixed)
    assert_equal 'relative', add(minutes_before: 10).payload['schedule_mode']
  end

  test 'legacy offsets follow the event while absolute times are left alone' do
    relative = @event.event_reminders.create!(user: @user, remind_at: @start - 5.minutes, minutes_before: 5)
    fixed = @event.event_reminders.create!(user: @user, remind_at: @start - 21.minutes, minutes_before: 30)
    move_to @start + 9.minutes
    assert_equal 'absolute', fixed.reload.payload['schedule_mode']
    move_to @start - 1.hour
    assert_equal @start - 65.minutes, relative.reload.remind_at
    assert_equal @start - 21.minutes, fixed.reload.remind_at
  end

  test 'AI approval uses current start and can re-enable a cancelled offset exactly once' do
    proposal = ai_proposal(minutes_before: 0, remind_at: @start.iso8601)
    move_to @start + 1.hour
    reminder = add(minutes_before: 0)
    remove(reminder)
    2.times { approve(proposal) }
    assert_equal reminder.id, EventReminder.pending.sole.id
    assert_equal @start + 1.hour, reminder.reload.remind_at
    assert_equal 0, reminder.minutes_before
    assert_equal 1, AiRecommendationFeedback.count
    travel_to @start + 1.hour
    assert_equal 1, notifications.length
    approve(ai_proposal(minutes_before: 0))
    assert_equal 1, notifications.length
    assert reminder.reload.delivered?
  end

  test 'AI absolute time stays fixed and invalid offset does not acknowledge the proposal' do
    approve(ai_proposal(remind_at: (@start - 11.minutes).iso8601))
    move_to @start + 1.hour
    assert_equal @start - 11.minutes, EventReminder.sole.remind_at
    invalid = ai_proposal(minutes_before: -1)
    assert_no_difference(['AiRecommendationFeedback.count', 'EventReminder.count']) { approve(invalid, status: 422) }
    assert invalid.reload.pending?
  end

  test 'new overdue manual and AI requests must not create notifications immediately' do
    assert_no_difference(['AiRecommendationFeedback.count', 'EventReminder.count']) do
      post reminders_url, params: { minutes_before: 121 }, as: :json
      assert_response 422
      assert_match(/過ぎています/, response.parsed_body.fetch('error'))
      approve(ai_proposal(remind_at: 1.minute.ago.iso8601), status: 422)
      assert_match(/過ぎています/, response.parsed_body.fetch('error'))
    end
    assert_empty notifications
  end

  test 'deleted event does not allow accepting an old AI reminder' do
    proposal = ai_proposal(minutes_before: 0)
    @event.destroy!
    assert_no_difference(['AiRecommendationFeedback.count', 'EventReminder.count']) { approve(proposal, status: 422) }
    assert_match(/見つかりません/, response.parsed_body.fetch('error'))
    assert proposal.reload.pending?
  end

  test 'all-day manual and AI reminders share the 09:00 anchor and follow date changes' do
    day = @start.tomorrow.beginning_of_day
    @event.update!(start_at: day, end_at: day.tomorrow, all_day: true)
    manual = add(minutes_before: 0)
    get reminders_url, as: :json
    assert_response :success
    assert_equal (day + 9.hours).iso8601, response.parsed_body.fetch('anchor_at')
    approve(ai_proposal(minutes_before: 10, remind_at: (day + 530.minutes).iso8601))
    assert_equal [day + 530.minutes, day + 9.hours], EventReminder.order(:remind_at).pluck(:remind_at)
    @event.update!(start_at: day.tomorrow, end_at: day.tomorrow.tomorrow)
    assert_equal day.tomorrow + 9.hours, manual.reload.remind_at
    assert_equal day.tomorrow + 530.minutes, EventReminder.order(:remind_at).first.remind_at
  end

  test 'changing only all-day mode moves only relative reminders' do
    day = @start.tomorrow.beginning_of_day
    @event.update!(start_at: day, end_at: day.tomorrow)
    relative = add(minutes_before: 10)
    fixed = add(remind_at: (day + 2.hours).iso8601)
    @event.update!(all_day: true)
    assert_equal day + 530.minutes, relative.reload.remind_at
    assert_equal day + 2.hours, fixed.reload.remind_at
  end

  test 'independent participants can share one time but cannot cancel each others reminders' do
    owner = @event.created_by
    other = create_user
    @event.event_participants.create!(user: other, source: :linked)
    other_reminder = @event.event_reminders.create!(user: other, remind_at: @start, minutes_before: 0)
    mine = add(minutes_before: 0)
    delete "/api/event_reminders/#{other_reminder.id}", as: :json
    assert_response :not_found
    move_to @start + 30.minutes
    assert_equal @start + 30.minutes, other_reminder.reload.remind_at
    assert_equal @start + 30.minutes, mine.reload.remind_at
    travel_to @start + 30.minutes
    assert_equal 1, notifications.length
    other_reminder.deliver!
    assert_equal [owner.id, other.id].sort, Notification.order(:user_id).pluck(:user_id)
  end

  test 'loss of participant access cancels delivery and denies reminder access' do
    @event.update!(created_by: create_user)
    link = @event.event_participants.create!(user: @user, source: :linked)
    reminder = add(minutes_before: 10)
    proposal = ai_proposal(minutes_before: 0)
    link.destroy!
    approve(proposal, status: 422)
    assert_match(/権限/, response.parsed_body.fetch('error'))
    get reminders_url, as: :json
    assert_response :forbidden
    post reminders_url, params: { minutes_before: 5 }, as: :json
    assert_response :forbidden
    travel_to @start
    assert_empty notifications
    assert reminder.reload.cancelled?
  end

  private

  def create_user
    User.create!(name: 'Synthetic Reminder', email: "reminder-#{SecureRandom.hex(6)}@example.invalid", password: 'password123')
  end

  def reminders_url
    "/api/events/#{@event.id}/reminders"
  end

  def add(**options)
    post reminders_url, params: options, as: :json
    assert_response :created
    @user.event_reminders.find(response.parsed_body.dig('reminder', 'id'))
  end

  def remove(reminder)
    delete "/api/event_reminders/#{reminder.id}", as: :json
    assert_response :success
  end

  def notifications
    get '/api/notifications', as: :json
    assert_response :success
    response.parsed_body.fetch('notifications')
  end

  def move_to(time, status: :success)
    patch "/api/events/#{@event.id}", params: { event: { start_at: time.iso8601, end_at: (time + 1.hour).iso8601 } }, as: :json
    assert_response status
    @event.reload
  end

  def ai_proposal(**options)
    conversation = AiConversation.find_or_create_by!(user: @user, scope_type: 'home')
    conversation.ai_recommendations.create!(user: @user, title: '会議のリマインダー', kind: 'event_reminder',
      source_event: @event, payload: options.merge(source_event_id: @event.id))
  end

  def approve(proposal, status: :success)
    post "/api/ai_recommendations/#{proposal.id}/accept_copy", as: :json
    assert_response status
  end
end
