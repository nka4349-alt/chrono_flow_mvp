# frozen_string_literal: true

require 'test_helper'
require 'securerandom'

class AiQuotedTitlesTest < ActionDispatch::IntegrationTest
  self.use_transactional_tests = true

  setup do
    travel_to Time.iso8601('2026-12-31T12:10:00+09:00')
    @user = User.create!(name: 'Test', email: "titles-#{SecureRandom.hex(8)}@example.invalid", password: 'password123')
    post '/login', params: { email: @user.email, password: 'password123' }
    assert_response :redirect
  end

  test 'B03 a Japanese comma in a quoted name does not split a third event' do
    assert_candidates '明日10時に「資料、確認」、明後日15時に「見積」の候補をください。',
      [['資料、確認', '01T10:00'], ['見積', '02T15:00']]
  end

  test 'B04 a quoted name beginning with a particle survives acceptance' do
    assert_candidates '明日の13時20分から1時間の「はじめての会議」の候補を提案してください。',
      [['はじめての会議', '01T13:20']]
  end

  test 'B05 a quoted name ending with an action survives acceptance' do
    assert_candidates '明日の13時20分から1時間の「予算案の登録」の候補を提案してください。',
      [['予算案の登録', '01T13:20']]
  end

  test 'internal list punctuation and conjunctions stay literal on both sides of a separator' do
    assert_candidates '明日10時に『はじめてのAPI, QA;そして再確認』、明後日15時に「資料。見積の登録」の候補をください。',
      [['はじめてのAPI, QA;そして再確認', '01T10:00'], ['資料。見積の登録', '02T15:00']]
  end

  test 'an embedded clock after a middle dot is part of the name' do
    assert_candidates '明日10時に「資料・15時の確認」、明後日15時に"QA, Review"の候補をください。',
      [['資料・15時の確認', '01T10:00'], ['QA, Review', '02T15:00']]
  end

  test 'a clock and duration separated by a middle dot stay inside the title' do
    assert_candidates '明日10時に「資料、15時・30分」、明後日15時に「見積」の候補をください。',
      [['資料、15時・30分', '01T10:00'], ['見積', '02T15:00']]
  end

  test 'spaces around a name do not disable the literal boundary' do
    assert_candidates '明日の13時20分から1時間の「 はじめての登録 」の候補を提案してください。',
      [['はじめての登録', '01T13:20']]
  end

  test 'the words for an all-day event inside a multi-event title never change its timing' do
    assert_candidates '明日10時に「資料、終日」、明後日15時に「見積」の候補をください。',
      [['資料、終日', '01T10:00'], ['見積', '02T15:00']]
  end

  test 'quotes shield a time range from scheduling even when no request suffix was specified' do
    assert_candidates '明日10時に「資料、15時から16時まで」、明後日15時に「予算の登録」',
      [['資料、15時から16時まで', '01T10:00'], ['予算の登録', '02T15:00']]
  end

  test 'a recurring card and all its nested event names keep the declared title' do
    post '/api/ai_chat/messages', params: { scope: 'home', body: '毎日10時に「はじめての登録」の候補をください。' }, as: :json
    assert_response :created
    card = response.parsed_body.fetch('recommendations').sole
    assert_equal 'はじめての登録(毎日)', card.fetch('title')
    assert_equal ['はじめての登録'], card.fetch('payload').fetch('events').pluck('title').uniq
  end

  test 'a real action outside the name is still removed' do
    assert_candidates '明日1320に会議を追加して', [['会議', '01T13:20']]
  end

  test 'a compact clock immediately before a quoted name is a schedule cue' do
    assert_candidates '明日1320「資料、確認」、明後日1500「予算案の登録」の候補をください。',
      [['資料、確認', '01T13:20'], ['予算案の登録', '02T15:00']]
  end

  private

  def assert_candidates(body, expected)
    assert_no_difference(['Event.count', 'EventReminder.count', 'Notification.count']) do
      post '/api/ai_chat/messages', params: { scope: 'home', body: body }, as: :json
    end
    assert_response :created
    chat = response.parsed_body
    cards = chat.fetch('recommendations').sort_by { |row| row.fetch('start_at') }
    assert_equal expected.size, cards.size, chat.fetch('messages').last.fetch('body')

    cards.zip(expected).each do |card, (title, start)|
      row = @user.ai_recommendations.find(card.fetch('id'))
      instant = Time.iso8601("2027-01-#{start}:00+09:00")
      assert_equal title, row.title
      assert_equal title, row.payload.fetch('title')
      assert_equal title, card.fetch('title')
      assert_equal title, card.fetch('payload').fetch('title')
      assert_equal instant, row.start_at
      assert_equal instant + 1.hour, row.end_at
      assert_difference('Event.count', 1) do
        post "/api/ai_recommendations/#{row.id}/accept_copy", as: :json
      end
      assert_response :success
      assert_equal title, response.parsed_body.fetch('recommendation').fetch('title')
      assert_equal title, response.parsed_body.fetch('event').fetch('title')
      assert_equal title, row.reload.created_event.title
      assert_equal instant, row.created_event.start_at
    end
  end
end
