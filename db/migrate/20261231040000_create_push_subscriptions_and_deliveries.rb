# frozen_string_literal: true

class CreatePushSubscriptionsAndDeliveries < ActiveRecord::Migration[7.1]
  def change
    create_table :push_subscriptions do |t|
      t.references :user, null: false, foreign_key: { on_delete: :cascade }
      t.string :endpoint_digest, null: false
      t.text :encrypted_subscription, null: false
      t.timestamps
      t.index :endpoint_digest, unique: true
    end

    create_table :push_deliveries do |t|
      t.references :notification, null: false, index: false, foreign_key: { on_delete: :cascade }
      t.references :push_subscription, null: false, foreign_key: { on_delete: :cascade }
      t.datetime :available_at, null: false
      t.integer :attempts, null: false, default: 0
      t.timestamps
      t.index [:notification_id, :push_subscription_id], unique: true
      t.index :available_at
    end

    add_index :event_reminders, :remind_at, where: 'status = 0', name: 'index_pending_reminders_due'
    add_index :notifications, [:user_id, :id]
  end
end
