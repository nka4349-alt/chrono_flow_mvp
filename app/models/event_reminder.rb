# frozen_string_literal: true

class EventReminder < ApplicationRecord
  class InvalidSchedule < StandardError; end

  belongs_to :user
  belongs_to :event

  enum status: {
    pending: 0,
    delivered: 1,
    cancelled: 2
  }, _default: :pending

  validates :remind_at, presence: true
  validates :minutes_before, numericality: { only_integer: true, greater_than_or_equal_to: 0 }

  scope :due, ->(now = Time.current) { pending.where('remind_at <= ?', now) }
  scope :upcoming, ->(now = Time.current) { pending.where('remind_at > ?', now) }

  def self.deliver_due_for_user!(user, now: Time.current)
    where(user: user).due(now).find_each do |reminder|
      reminder.deliver!(now: now)
    end
  end

  # The caller holds the event lock. AI includes a preview timestamp alongside
  # its offset, so recalculate that time from the current event on acceptance.
  def self.schedule!(user:, event:, options:, source:, metadata: {})
    minutes = parse_minutes(options.fetch(:minutes_before, 30))
    fixed_time = parse_timestamp(options[:remind_at]) if options.key?(:remind_at)
    absolute = fixed_time.present? && !(source == 'ai_recommendation' && options.key?(:minutes_before))
    base = anchor(event.start_at, event.all_day?)
    time = absolute ? fixed_time : base - minutes.minutes
    reminder = lock.find_or_initialize_by(user: user, event: event, remind_at: time)
    return reminder if reminder.delivered?
    raise InvalidSchedule, 'この時刻の通知はすでに配信済みです。' if reminder.delivered_at.present?

    mode = absolute ? 'absolute' : 'relative'
    if reminder.persisted? && reminder.pending?
      if reminder.schedule_mode(base, event.start_at) != mode
        raise InvalidSchedule, '同じ時刻に別の通知設定があります。先に既存の通知設定を解除してください。'
      end
      return reminder
    end

    raise InvalidSchedule, '通知時刻を過ぎています。これからの日時を指定してください。' if time < Time.current

    reminder.update!(minutes_before: minutes, status: :pending,
      payload: metadata.merge('source' => source, 'schedule_mode' => mode))
    reminder
  end

  def self.parse_minutes(value)
    return value.to_i if value.to_s.match?(/\A[0-9]{1,10}\z/) && value.to_i <= 2_147_483_647

    raise InvalidSchedule, '通知は開始時の0分、または開始前の分数を整数で指定してください。'
  end

  def self.parse_timestamp(value)
    text = value.to_s
    raise ArgumentError unless text.match?(/
      \A\d{4}-\d{2}-\d{2}[T\x20](?:[01]\d|2[0-3]):[0-5]\d
      (?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?\z
    /x)

    Date.iso8601(text.first(10))
    Time.zone.iso8601(text.tr(' ', 'T'))
  rescue ArgumentError, RangeError
    raise InvalidSchedule, '通知の日時を正しく指定してください。'
  end

  def self.anchor(start_at, all_day)
    all_day ? start_at.in_time_zone.change(hour: 9) : start_at
  end

  def self.reschedule_for!(event)
    old_anchor = anchor(event.start_at_before_last_save, event.all_day_before_last_save)
    new_anchor = anchor(event.start_at, event.all_day?)
    return if old_anchor == new_anchor

    # Move the leading edge first to free slots for adjacent offsets. A fixed
    # time or delivered receipt must never be silently displaced.
    reminders = where(event: event).order(remind_at: new_anchor > old_anchor ? :desc : :asc).lock.to_a
    slots = reminders.index_by { |item| [item.user_id, item.remind_at] }
    moving = reminders.select do |item|
      next unless item.pending?

      mode = item.schedule_mode(old_anchor, event.start_at_before_last_save)
      # Once inferred, keep a legacy fixed time fixed even if the new event
      # happens to line up with the old default offset.
      item.update!(payload: item.payload.merge('schedule_mode' => mode)) if item.payload['schedule_mode'].blank?
      mode == 'relative'
    end
    moving.each do |item|
      time = new_anchor - item.minutes_before.minutes
      next if item.remind_at == time

      occupied = slots[[item.user_id, time]]
      if occupied && !(occupied.cancelled? && occupied.delivered_at.nil?)
        event.errors.add(:base, '変更後の通知時刻が他の通知と重なります。通知設定を確認してください。')
        raise ActiveRecord::RecordInvalid, event
      end

      if occupied
        occupied.update!(status: :pending, minutes_before: item.minutes_before, payload: item.payload)
        item.update!(status: :cancelled)
      else
        slots.delete([item.user_id, item.remind_at])
        item.update!(remind_at: time)
        slots[[item.user_id, time]] = item
      end
    end
  end

  def schedule_mode(old_anchor, original_start)
    mode = payload['schedule_mode']
    return mode if mode.present?

    # Before schedule_mode, all-day reminders used midnight for manual entries
    # and 09:00 for AI entries. Preserve unmatched timestamps as fixed times.
    relative = remind_at == old_anchor - minutes_before.minutes || remind_at == original_start - minutes_before.minutes
    relative ? 'relative' : 'absolute'
  end

  def deliver!(now: Time.current)
    return unless user

    result = SecretaryMutation::NativeWriterGuard.with_events(actor: user, event_ids: [event_id]) do |events|
      reminder = self.class.lock.find_by(id: id, event_id: event_id, user_id: user_id)
      reminder&.deliver_under_lock!(events.fetch(event_id), now)
    end
    reload if persisted?
    result
  rescue SecretaryMutation::NativeWriterGuard::MissingTarget, SecretaryMutation::NativeWriterGuard::Forbidden,
         ActiveRecord::RecordNotFound
    nil
  end

  protected

  def deliver_under_lock!(event, now)
    return unless pending? && remind_at <= now

    unless event.created_by_id == user_id || EventParticipant.exists?(event_id: event.id, user_id: user_id)
      update!(status: :cancelled)
      return
    end

    Notification.create!(user: user, kind: :event_reminder, payload: {
      event_id: event_id, event_title: event.title,
      event_start_at: event.start_at.iso8601, event_end_at: event.end_at.iso8601,
      all_day: event.all_day?, remind_at: remind_at.iso8601,
      minutes_before: minutes_before, schedule_mode: payload['schedule_mode']
    })
    update!(status: :delivered, delivered_at: Time.current)
  end
end
