# frozen_string_literal: true

class Notification < ApplicationRecord
  belongs_to :user

  enum kind: {
    event_changed: 0,
    event_request: 1,
    mention: 2,
    message: 3,
    friend_request: 4,
    event_reminder: 5
  }, _default: :event_changed

  scope :unread, -> { where(read_at: nil) }
  scope :pending_friend_requests, -> { friend_request.where("COALESCE(payload ->> 'status', 'pending') = 'pending'") }

  # Store the work in the same transaction as the in-app reminder. No network
  # calls or new subscriptions while handling a calendar request.
  after_create :queue_reminder_push, if: :event_reminder?

  private

  def queue_reminder_push
    return unless PushSubscription.configured?

    user.push_subscriptions.lock('FOR KEY SHARE').pluck(:id).each do |subscription_id|
      PushDelivery.create!(notification_id: id, push_subscription_id: subscription_id, available_at: Time.current)
    end
  end
end
