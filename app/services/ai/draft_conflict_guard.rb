# frozen_string_literal: true

module Ai
  # Called under NativeWriterGuard's actor and recommendation locks, before
  # writing any member of a draft. Routed proposals have their own strict guard.
  class DraftConflictGuard
    class Duplicate < StandardError; end

    class Overlap < StandardError
      attr_reader :token

      def initialize(message, token)
        @token = token
        super(message)
      end
    end

    def initialize(user:, recommendation:)
      @user = user
      @recommendation = recommendation
    end

    def check!(events, confirmation_token:)
      return unless @recommendation.draft_event?
      return if TravelRouting::RecommendationGuard.routing?(@recommendation.payload)

      slots = events.map { |event| slot(event) }
      if slots.uniq.size != slots.size
        raise Duplicate, '候補の中に同じ名前・日時の予定があります。内容を確認してもう一度相談してください。'
      end

      collisions = conflicting_events(events)
      if collisions.any? { |existing| slots.include?(slot(existing)) }
        raise Duplicate, '同じ名前・日時の予定がすでにあります。予定は追加していません。'
      end

      internal = events.sort_by(&:start_at).each_cons(2).any? { |left, right| left.end_at > right.start_at }
      return if collisions.empty? && !internal

      # Sign only a digest. Never expose calendar titles or IDs in the response.
      changes = collisions.map { |event| [event.id, event.updated_at.utc.iso8601(6), *slot(event)] }
      context = [@user.id, @recommendation.id, @recommendation.updated_at.utc.iso8601(6), slots, changes]
      digest = Digest::SHA256.hexdigest(JSON.generate(context))
      verifier = Rails.application.message_verifier('ai-draft-calendar-confirmation')
      return if confirmation_token.is_a?(String) && verifier.verified(confirmation_token) == digest

      reason = []
      reason << '既存の予定と時間が重なります。' if collisions.any?
      reason << '候補内の予定同士で時間が重なります。' if internal
      raise Overlap.new("#{reason.join}重ねて追加しますか？", verifier.generate(digest, expires_in: 5.minutes))
    end

    private

    def slot(event)
      [event.title.strip, event.start_at.utc.iso8601(6), event.end_at.utc.iso8601(6)]
    end

    def conflicting_events(events)
      # Match the home calendar (including participation but excluding group-only
      # events). The actor lock serializes personal writes. Shared events can also
      # move under a different owner's lock, so take a read lock on those rows.
      participating = @user.participating_events.select(:id)
      owned = @user.created_events.where.missing(:event_groups).select('events.id')
      calendar = Event.where(id: owned).or(Event.where(id: participating))
      Event.where(id: participating).where.not(created_by_id: @user.id).order(:id).lock('FOR SHARE').pluck(:id)
      calendar.where('start_at < ? AND end_at > ?', events.map(&:end_at).max, events.map(&:start_at).min)
        .select(:id, :title, :start_at, :end_at, :updated_at).order(:id).select do |existing|
          events.any? { |event| existing.start_at < event.end_at && existing.end_at > event.start_at }
        end
    end
  end
end
