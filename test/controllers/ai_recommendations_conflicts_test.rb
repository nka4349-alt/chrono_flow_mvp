# frozen_string_literal: true

require 'test_helper'
require 'securerandom'

class AiRecommendationsConflictsTest < ActionDispatch::IntegrationTest
  self.use_transactional_tests = true

  setup do
    travel_to Time.zone.local(2026, 12, 31, 12, 10)
    @user = user_record
    @conversation = AiConversation.create!(user: @user, scope_type: 'home')
    post '/login', params: { email: @user.email, password: 'password123' }
    assert_response :redirect
    @start = Time.zone.local(2027, 1, 1, 13, 20)
    @end = @start + 1.hour
  end

  test 'a later card cannot duplicate a new card with the same title and time' do
    old = draft(status: :later)
    fresh = draft
    accept(fresh)
    assert_response :success
    reject_without_writes(old, :conflict)
    assert_equal 'duplicate', response.parsed_body['code']
    refute response.parsed_body.key?('confirmation_token')
    assert old.reload.later?
    assert_equal 1, @user.created_events.count
  end

  test 'a new conflict requires confirmation and acceptance remains idempotent' do
    proposal = draft
    busy
    token = confirmation_for(proposal)
    refute_includes response.body, '別の予定'
    assert_difference(['Event.count', 'EventParticipant.count', 'AiRecommendationFeedback.count'], 1) do
      accept(proposal, token)
    end
    assert_response :success
    assert proposal.reload.accepted_copy?
    assert_no_difference('Event.count') { accept(proposal, token) }
    assert_response :success
  end

  test 'confirmation cannot be reused for a different card, revised conflicts or after expiry' do
    proposal = draft
    busy
    token = confirmation_for(proposal)
    reject_without_writes(draft, :conflict, token)
    busy(from: @start + 30.minutes)
    reject_without_writes(proposal, :conflict, token)
    refreshed = response.parsed_body.fetch('confirmation_token')
    refute_equal token, refreshed
    travel 6.minutes
    reject_without_writes(proposal, :conflict, refreshed)
    reject_without_writes(proposal, :conflict, 'invalid')
  end

  test 'even a confirmed draft cannot duplicate a subsequently added identical event' do
    proposal = draft
    busy
    token = confirmation_for(proposal)
    @user.created_events.create!(title: '会議', start_at: @start, end_at: @end)
    reject_without_writes(proposal, :conflict, token)
    assert_equal 'duplicate', response.parsed_body['code']
  end

  test 'a participant event counts once and unrelated users and adjacent intervals do not conflict' do
    other = user_record
    @user.created_events.create!(title: '直前', start_at: @start - 1.hour, end_at: @start)
    @user.created_events.create!(title: '直後', start_at: @end, end_at: @end + 1.hour)
    other.created_events.create!(title: '会議', start_at: @start, end_at: @end)
    shared = busy(owner: other)
    participant = shared.event_participants.create!(user: @user, source: :copied)
    proposal = draft
    confirmation_for(proposal)
    participant.destroy!
    accept(proposal)
    assert_response :success
  end

  test 'bundle conflicts are checked per actual interval and once for the entire bundle' do
    first = part(@start, @end)
    last = part(@end + 2.hours, @end + 3.hours)
    busy(from: @end + 2.hours)
    proposal = draft(payload: { events: [first, last] })
    token = confirmation_for(proposal)
    assert_difference('Event.count', 2) { accept(proposal, token) }
    assert_response :success
  end

  test 'a gap between bundle events is available for unrelated meetings' do
    busy(from: @end)
    proposal = draft(payload: { events: [part(@start, @end), part(@end + 2.hours, @end + 3.hours)] })
    assert_difference('Event.count', 2) { accept(proposal) }
    assert_response :success
  end

  test 'a malformed, reversed or zero-length member is rejected without saving earlier entries' do
    from = @end + 1.hour
    [part(from, from), part(from, @end), part(from, from + 1.hour).except(:end_at),
     { start_at: 'invalid', end_at: @end.iso8601 }, nil].each do |entry|
      reject_without_writes(draft(payload: { events: [part(@start, @end), entry] }), 422)
    end
    reject_without_writes(draft(payload: part(@start, @start)), 422)
  end

  test 'an exact duplicate inside one bundle cannot save twice' do
    reject_without_writes(draft(payload: { events: [part(@start, @end)] * 2 }), :conflict)
    assert_equal 'duplicate', response.parsed_body['code']
  end

  test 'personal drafts ignore group-only events when the actor is not a participant' do
    group = Group.create!(owner_id: @user.id, name: 'Synthetic Group')
    event = busy
    event.event_groups.create!(group: group)
    proposal = draft
    accept(proposal)
    assert_response :success
    assert proposal.reload.accepted_copy?
  end

  test 'overlapping entries in one bundle need explicit confirmation' do
    proposal = draft(payload: { events: [part(@start, @end), part(@start + 5.minutes, @end)] })
    token = confirmation_for(proposal)
    assert_includes response.parsed_body.fetch('error'), '候補内'
    assert_difference('Event.count', 2) { accept(proposal, token) }
    assert_response :success
  end

  test 'a zero-length AI time edit cannot alter an existing event' do
    event = busy
    original_end = event.end_at
    proposal = @conversation.ai_recommendations.create!(
      user: @user, kind: 'event_update', title: '時間を変更', source_event: event,
      payload: { updates: { end_at: event.start_at.iso8601 } }
    )
    reject_without_writes(proposal, 422)
    assert_equal original_end, event.reload.end_at
  end

  private

  def user_record
    User.create!(name: 'Synthetic', email: "draft-#{SecureRandom.hex(6)}@example.invalid", password: 'password123')
  end

  def busy(owner: @user, from: @start + 5.minutes)
    owner.created_events.create!(title: '別の予定', start_at: from, end_at: from + 10.minutes)
  end

  def draft(payload: {}, status: :pending)
    @conversation.ai_recommendations.create!(user: @user, kind: 'draft_event', status: status,
      title: '会議', start_at: @start, end_at: @end, payload: payload)
  end

  def part(from, to)
    { title: '会議', start_at: from.iso8601, end_at: to.iso8601, all_day: false }
  end

  def accept(proposal, token = nil)
    post "/api/ai_recommendations/#{proposal.id}/accept_copy",
      params: { confirmation_token: token }.compact, as: :json
  end

  def reject_without_writes(proposal, status, token = nil)
    assert_no_difference(['Event.count', 'EventParticipant.count', 'AiRecommendationFeedback.count']) do
      accept(proposal, token)
    end
    assert_response status
    refute proposal.reload.accepted_copy?
  end

  def confirmation_for(proposal)
    reject_without_writes(proposal, :conflict)
    assert_equal 'conflict', response.parsed_body['code']
    assert response.parsed_body['confirmation_token'].present?
    response.parsed_body.fetch('confirmation_token')
  end
end
