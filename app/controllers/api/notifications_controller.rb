# frozen_string_literal: true

module Api
  class NotificationsController < BaseController
    # GET /api/notifications
    def index
      response.headers['Cache-Control'] = 'private, no-store'
      EventReminder.deliver_due_for_user!(current_user)

      limit = params[:limit].to_i
      limit = 50 if limit <= 0 || limit > 200

      scope = current_user.notifications.order(id: :desc)
      if params.key?(:before_id)
        cursor = positive_id(params[:before_id])
        return json_error('表示位置が正しくありません', status: :bad_request) unless cursor

        scope = scope.where('id < ?', cursor)
      end
      notifications = scope.limit(limit + 1).to_a

      render json: {
        unread_count: current_user.notifications.unread.count,
        has_more: notifications.size > limit,
        notifications: notifications.first(limit).map { |n|
          {
            id: n.id,
            kind: n.kind,
            payload: n.payload,
            read_at: n.read_at&.iso8601,
            created_at: n.created_at&.iso8601
          }
        }
      }
    end

    # PATCH /api/notifications/:id/read
    def read
      notification = current_user.notifications.find(params[:id])
      mark_read(current_user.notifications.where(id: notification.id))
    end

    # Only mark messages visible when the panel was loaded, never later arrivals.
    def read_all
      through = positive_id(params[:through_id])
      return json_error('対象の通知を指定してください', status: :bad_request) unless through

      current_user.notifications.find(through)
      mark_read(current_user.notifications.where('id <= ?', through))
    end

    private

    def positive_id(value)
      value.to_s.to_i if value.to_s.match?(/\A[1-9][0-9]{0,17}\z/)
    end

    def mark_read(scope)
      rows = scope.unread.select(:id, :payload).to_a
      SecretaryMutation::NativeWriterGuard.with_events(
        actor: current_user, event_ids: rows.map { |row| notification_event_id(row) }, require_all: false
      ) do
        scope.unread.where(id: rows.map(&:id)).update_all(read_at: Time.current, updated_at: Time.current)
      end
      render json: { ok: true, unread_count: current_user.notifications.unread.count }
    end

    def notification_event_id(notification)
      value = notification.payload.is_a?(Hash) ? notification.payload['event_id'] : nil
      Integer(value, exception: false)
    end
  end
end
