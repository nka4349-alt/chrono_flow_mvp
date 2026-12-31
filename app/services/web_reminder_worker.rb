# frozen_string_literal: true

# Runs inside one Puma process per instance. The dispatcher locks reminders
# and leases push jobs, so overlapping deploys can drain the same queue.
class WebReminderWorker
  def initialize(dispatcher: ReminderDispatcher, interval: 10)
    @dispatcher = dispatcher
    @interval = interval
    @stop = Queue.new
  end

  def start
    return self if @thread&.alive?

    @thread = Thread.new do
      Thread.current.name = "chronoflow-reminders"
      Rails.logger.info("Reminder worker started (web push configured: #{PushSubscription.configured?})")
      until @stop.closed?
        tick
        @stop.pop(timeout: @interval)
      end
    end
    self
  end

  def stop
    @stop.close
    @thread&.join(5)
  end

  private

  def tick
    Rails.application.executor.wrap do
      stats = @dispatcher.run { @stop.closed? }
      Rails.logger.info("Reminder worker #{stats.to_json}") if stats.any?
    end
  rescue StandardError => e
    # A transient database outage must not kill the background loop.
    Rails.logger.error("Reminder worker failed (#{e.class})")
  end
end
