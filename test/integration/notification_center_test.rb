# frozen_string_literal: true

require 'test_helper'

class NotificationCenterTest < ActionDispatch::IntegrationTest
  setup do
    @user = make_user('Recipient')
    @other = make_user('Requester')
    login(@user)
  end

  test 'list is private, newest first, has a stable cursor and shows the total unread count' do
    a, b, c = 3.times.map { @user.notifications.create!(kind: :message) }
    other = @other.notifications.create!(kind: :message)
    get '/api/notifications', params: { limit: 2 }, as: :json
    assert_response :success
    assert_equal [c.id, b.id], response.parsed_body['notifications'].pluck('id')
    assert response.parsed_body['has_more']
    assert_equal 3, response.parsed_body['unread_count']
    assert_includes response.headers['Cache-Control'], 'no-store'
    get '/api/notifications', params: { before_id: b.id }, as: :json
    assert_equal [a.id], response.parsed_body['notifications'].pluck('id')
    refute response.parsed_body['has_more']
    patch "/api/notifications/#{other.id}/read", as: :json
    assert_response :not_found
    assert_nil other.reload.read_at
    patch '/api/notifications/read_all', params: { through_id: other.id }, as: :json
    assert_response :not_found
    assert_equal 3, @user.notifications.unread.count
    patch '/api/notifications/read_all', params: { through_id: b.id }, as: :json
    assert_response :success
    assert_equal [c.id], @user.notifications.unread.ids
    assert_equal 1, response.parsed_body['unread_count']
    assert_nil other.reload.read_at
  end

  test 'reading a friend request does not accept, reject, hide or duplicate it' do
    request = @user.notifications.create!(kind: :friend_request, payload: { from_user_id: @other.id, status: 'pending' })
    patch "/api/notifications/#{request.id}/read", as: :json
    assert_response :success
    assert request.reload.read_at
    get '/api/friend_requests', as: :json
    assert_equal [request.id], response.parsed_body['requests'].pluck('id')
    get '/api/users', params: { q: @other.name }, as: :json
    assert response.parsed_body['users'].sole['pending_received']
    login(@other)
    assert_no_difference 'Notification.count' do
      post '/api/friend_requests', params: { user_id: @user.id }, as: :json
      assert response.parsed_body['already_requested']
    end
    login(@user)
    patch "/api/friend_requests/#{request.id}", params: { decision: 'reject' }, as: :json
    assert_response :success
    get '/api/friend_requests', as: :json
    assert_empty response.parsed_body['requests']
  end

  test 'missing cursor must not mark all read' do
    note = @user.notifications.create!(kind: :message)
    patch '/api/notifications/read_all', as: :json
    assert_response :bad_request
    assert_nil note.reload.read_at
  end

  test 'home includes an accessible panel, reminder control, install manifest and javascript modules' do
    get '/'
    assert_response :success
    assert_select '#cf-notifications-open'
    assert_select 'dialog#cf-notifications #cf-push-settings'
    assert_select '#cf-reminder-offset option[value="0"]'
    assert_select 'link[rel=manifest][href="/manifest.webmanifest"]'
    assert_includes response.body, 'push_settings'
    assert_includes response.body, '"notifications":'
  end

  private

  def make_user(name)
    User.create!(name: name, email: "#{SecureRandom.hex(8)}@example.invalid", password: 'test-password')
  end

  def login(user)
    post '/login', params: { email: user.email, password: 'test-password' }
    assert_response :redirect
  end
end
