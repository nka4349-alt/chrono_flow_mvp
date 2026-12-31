# frozen_string_literal: true

module Api
  class EventRemindersController < BaseController
    before_action :set_event, only: %i[index create]

    rescue_from SecretaryMutation::NativeWriterGuard::Forbidden do
      json_error('この予定の通知を操作する権限がありません。', status: :forbidden)
    end
    rescue_from ActiveRecord::RecordNotFound, SecretaryMutation::NativeWriterGuard::MissingTarget do
      json_error('予定または通知が見つかりません。', status: :not_found)
    end

    # GET /api/events/:event_id/reminders
    def index
      authorize_event_visible!
      response.headers['Cache-Control'] = 'private, no-store'
      reminders = current_user.event_reminders.where(event: @event).order(remind_at: :asc, id: :asc)
      render json: {
        anchor_at: EventReminder.anchor(@event.start_at, @event.all_day?).iso8601,
        reminders: reminders.map { |reminder| serialize_reminder(reminder) }
      }
    end

    # POST /api/events/:event_id/reminders
    def create
      reminder = nil
      SecretaryMutation::NativeWriterGuard.with_events(actor: current_user, event_ids: [@event.id]) do |locked_events|
        @event = locked_events.fetch(@event.id)
        authorize_event_visible!
        reminder = EventReminder.schedule!(user: current_user, event: @event, options: params, source: 'manual')
      end

      render json: { reminder: serialize_reminder(reminder) }, status: :created
    rescue EventReminder::InvalidSchedule => e
      json_error(e.message, status: 422)
    end

    # DELETE /api/event_reminders/:id
    def destroy
      reminder = current_user.event_reminders.find(params[:id])
      SecretaryMutation::NativeWriterGuard.with_events(actor: current_user, event_ids: [reminder.event_id]) do
        reminder = current_user.event_reminders.lock.find(reminder.id)
        reminder.update!(status: :cancelled) if reminder.pending?
      end
      render json: { ok: true, reminder: serialize_reminder(reminder) }
    end

    private

    def set_event
      @event = Event.find(params[:event_id])
    end

    def authorize_event_visible!
      return if @event.created_by_id.to_i == current_user.id.to_i
      return if EventParticipant.exists?(event_id: @event.id, user_id: current_user.id)

      raise SecretaryMutation::NativeWriterGuard::Forbidden
    end

    def serialize_reminder(reminder)
      {
        id: reminder.id,
        event_id: reminder.event_id,
        remind_at: reminder.remind_at&.iso8601,
        minutes_before: reminder.minutes_before,
        status: reminder.status,
        delivered_at: reminder.delivered_at&.iso8601,
        payload: reminder.payload
      }
    end
  end
end
