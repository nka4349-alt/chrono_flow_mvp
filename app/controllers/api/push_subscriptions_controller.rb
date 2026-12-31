# frozen_string_literal: true

module Api
  class PushSubscriptionsController < BaseController
    def show
      configured = PushSubscription.configured?
      response.headers['Cache-Control'] = 'private, no-store'
      render json: {
        configured: configured,
        public_key: configured ? PushSubscription.vapid[:public_key] : nil,
        subscribed: current_user.push_subscriptions.exists?(id: session[:push_subscription_id])
      }
    end

    def create
      return json_error('端末への通知は準備中です', status: :service_unavailable) unless PushSubscription.configured?

      data = params[:subscription]
      raise PushSubscription::Invalid unless data.is_a?(ActionController::Parameters) && data.present?

      record = PushSubscription.register!(current_user, data.permit(:endpoint, keys: %i[p256dh auth]),
        previous_id: session[:push_subscription_id])
      session[:push_subscription_id] = record.id
      render json: { ok: true }
    rescue PushSubscription::Invalid => e
      # Never include the endpoint, keys or underlying exception in diagnostics.
      Rails.logger.info("Push subscription rejected code=#{e.code}")
      json_error('この端末の通知設定を確認してください', status: 422, extra: { code: e.code })
    rescue PushSubscription::Conflict
      json_error('この端末ではすでに通知が設定されています', status: :conflict)
    end

    def destroy
      detach_push_subscription
      render json: { ok: true }
    end
  end
end
