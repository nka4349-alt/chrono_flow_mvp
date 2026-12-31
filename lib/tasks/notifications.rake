# frozen_string_literal: true

namespace :notifications do
  desc 'Process due reminders and queued web pushes once'
  task dispatch: :environment do
    stats = ReminderDispatcher.run
    puts stats.to_json
    abort 'Some reminders failed, check the application logs' if stats[:errors].positive?
  end

  desc 'Poll for due reminders in a dedicated process'
  task work: :environment do
    stopping = false
    %w[INT TERM].each { |signal| Signal.trap(signal) { stopping = true } }
    puts "Reminder worker started (web push configured: #{PushSubscription.configured?})"
    until stopping
      Rails.application.executor.wrap do
        result = ReminderDispatcher.run { stopping }
        puts result.to_json if result.any?
      end
      10.times do
        break if stopping
        sleep 1
      end
    end
  end
end
