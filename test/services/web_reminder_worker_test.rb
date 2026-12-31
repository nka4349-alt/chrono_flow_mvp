# frozen_string_literal: true

require "test_helper"

class WebReminderWorkerTest < ActiveSupport::TestCase
  test "a transient error is retried, and shutdown wakes a sleeping worker" do
    calls = Queue.new
    dispatcher = Object.new
    attempts = 0
    dispatcher.define_singleton_method(:run) do |&stopping|
      attempts += 1
      raise ActiveRecord::ConnectionTimeoutError if attempts == 1

      calls << [Thread.current, stopping]
      {}
    end
    worker = WebReminderWorker.new(dispatcher: dispatcher, interval: 0.02)
    assert_same worker, worker.start.start
    thread, stopped = calls.pop(timeout: 3)
    assert thread&.alive?
    refute stopped.call
    worker.stop
    assert stopped.call
    refute thread.alive?
  ensure
    worker&.stop
  end

  test "a stop requested before dispatch leaves due reminders pending" do
    user = User.create!(name: "Test", email: "shutdown-#{SecureRandom.hex}@example.invalid", password: "test-password")
    event = user.created_events.create!(title: "Synthetic", start_at: 5.minutes.from_now, end_at: 1.hour.from_now)
    reminder = user.event_reminders.create!(event: event, minutes_before: 10, remind_at: 5.minutes.ago)
    assert_empty ReminderDispatcher.run { true }
    assert reminder.reload.pending?
    assert_empty user.notifications
  end
end
