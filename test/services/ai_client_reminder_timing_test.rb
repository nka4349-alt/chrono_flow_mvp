# frozen_string_literal: true

require 'test_helper'

class AiClientReminderTimingTest < ActiveSupport::TestCase
  def ask(text)
    context = {
      scope: 'home', timezone: 'Asia/Tokyo', now: '2026-12-31T12:30:00+09:00',
      personal_events: [{ id: 40, title: '会議', start_at: '2027-01-01T00:05:00+09:00',
                          end_at: '2027-01-01T01:05:00+09:00', all_day: false }],
      peer_events: [], contacts: [], friends: []
    }
    client = Ai::Client.new(context: context, user_message: text)
    client.define_singleton_method(:request_remote) { raise 'Unexpected remote request' }
    client.call
  end

  test 'start time, an offset across midnight and compound offsets preserve the whole duration' do
    { '開始時' => 0, '0分前' => 0, '１０分前' => 10, '1時間30分前' => 90,
      '1時間半前' => 90, '1時間前' => 60 }.each do |offset, minutes|
      message = "会議の#{offset}に通知して"
      result = ask(message)
      assert_equal 1, result[:recommendations].length, message
      reminder = result[:recommendations].sole
      assert_equal 'event_reminder', reminder['kind'], message
      assert_equal minutes, reminder.dig('payload', 'minutes_before'), message
      assert_equal (Time.zone.local(2027, 1, 1, 0, 5) - minutes.minutes).iso8601,
        reminder.dig('payload', 'remind_at'), message
    end
  end

  test 'invalid, fractional and competing offsets never become a different reminder' do
    ['-10分前', '1.5時間前', '1000分前', '100時間前', '10分前と5分前', '1時間80分前'].each do |offset|
      result = ask("会議の#{offset}に通知して")
      assert_empty result[:recommendations], offset
    end
  end
end
