# frozen_string_literal: true

# A pending, per-device outbox. A lease allows the worker to restart without
# holding a database lock across an external request.
class PushDelivery < ApplicationRecord
  belongs_to :notification
  belongs_to :push_subscription

  LEASE = 1.minute
  MAX_AGE = 10.minutes
  MAX_ATTEMPTS = 4

  def self.claim
    transaction do
      entry = where(available_at: ..Time.current).order(:available_at, :id).lock('FOR UPDATE SKIP LOCKED').first
      entry&.update!(available_at: LEASE.from_now, attempts: entry.attempts + 1)
      entry
    end
  end

  def dispatch!(transport: WebPush)
    subscription = push_subscription
    notice = notification
    return discard unless subscription && notice && subscription.user_id == notice.user_id
    return discard if attempts > MAX_ATTEMPTS || !notice.event_reminder? || notice.read_at?
    return discard unless current_reminder?(notice)

    ttl = (expires_at(notice) - Time.current).floor
    return discard unless ttl.positive?

    credentials = subscription.credentials
    message = reminder_message(notice.id, credentials.fetch(:endpoint))
    # The claim transaction is over. Return the worker's connection while
    # waiting on the push service, without releasing any caller's transaction.
    pool = self.class.connection_pool
    pool.release_connection unless pool.connection.transaction_open?
    transport.payload_send(**credentials, message: message.to_json, vapid: PushSubscription.vapid,
      ttl: ttl, urgency: 'high', open_timeout: 4, read_timeout: 5, ssl_timeout: 4)
    discard
    :sent
  rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription
    PushSubscription.where(id: subscription.id, updated_at: subscription.updated_at).delete_all
    discard
    :expired
  rescue WebPush::TooManyRequests, WebPush::PushServiceError, Timeout::Error, SocketError,
         SystemCallError, IOError, OpenSSL::SSL::SSLError => e
    retry_later(e)
  rescue WebPush::Error, PushSubscription::Invalid, ActiveSupport::MessageEncryptor::InvalidMessage,
         OpenSSL::OpenSSLError, ArgumentError => e
    Rails.logger.warn("Push delivery skipped (#{e.class})")
    discard
  end

  private

  def reminder_message(notice_id, endpoint)
    # Keep the original fields for older workers. Never include event or account details.
    message = { title: 'ChronoFlow', body: '予定のリマインダーがあります', tag: "cf-#{notice_id}" }
    return message unless URI.parse(endpoint).host == 'web.push.apple.com'

    # WebKit's declarative parser expects an absolute URL. Use only Render's
    # service origin, never the VAPID contact address or a client-supplied URL.
    origin = ENV['RENDER_EXTERNAL_URL'].to_s.delete_suffix('/')
    return message unless origin.match?(%r{\Ahttps://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.onrender\.com\z})

    notification = message.merge(navigate: "#{origin}/#notifications", silent: false, lang: 'ja')
    message.merge(web_push: 8030, notification: notification)
  end

  def current_reminder?(notice)
    payload = notice.payload
    event = Event.find_by(id: payload['event_id'])
    return false unless event && event.start_at.to_i == Time.iso8601(payload.fetch('event_start_at')).to_i
    return false unless event.end_at > Time.current && notice.user.active_for_specialist?
    return false unless event.created_by_id == notice.user_id || event.event_participants.exists?(user_id: notice.user_id)

    due = Time.iso8601(payload.fetch('remind_at'))
    event.event_reminders.delivered.exists?(user_id: notice.user_id, remind_at: due...due + 1.second)
  rescue KeyError, ArgumentError, TypeError
    false
  end

  def expires_at(notice)
    [Time.iso8601(notice.payload.fetch('remind_at')) + MAX_AGE,
     Time.iso8601(notice.payload.fetch('event_end_at'))].min
  end

  def discard
    self.class.where(id: id, attempts: attempts).delete_all
    :discarded
  end

  def retry_later(error)
    Rails.logger.warn("Push delivery failed (#{error.class}, attempt #{attempts})")
    delay = 15 * (2**(attempts - 1))
    if error.is_a?(WebPush::TooManyRequests)
      delay = [delay, error.response['Retry-After'].to_i].max
    end
    return discard if attempts >= MAX_ATTEMPTS || delay.seconds.from_now >= expires_at(notification)

    self.class.where(id: id, attempts: attempts).update_all(available_at: delay.seconds.from_now)
    :retry
  end
end
