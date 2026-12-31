# frozen_string_literal: true

class ReminderDispatcher
  def self.run(transport: WebPush)
    result = Hash.new(0)
    EventReminder.due.joins(:user).merge(User.active).find_each(batch_size: 100) do |reminder|
      break if block_given? && yield

      reminder.deliver!
      result[:checked] += 1
    rescue ActiveRecord::RecordNotFound, SecretaryMutation::NativeWriterGuard::MissingTarget,
           SecretaryMutation::NativeWriterGuard::Forbidden
      result[:changed] += 1
    rescue StandardError => e
      result[:errors] += 1
      Rails.logger.error("Reminder dispatch failed (#{e.class})")
    end

    if PushSubscription.configured?
      100.times do
        break if block_given? && yield

        entry = PushDelivery.claim
        break unless entry

        result[entry.dispatch!(transport: transport)] += 1
      rescue StandardError => e
        result[:errors] += 1
        Rails.logger.error("Push worker failed (#{e.class})")
      end
    end
    result
  end
end
