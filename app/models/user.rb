# frozen_string_literal: true

class User < ApplicationRecord
  SPECIALIST_STATUSES = %w[active suspended].freeze

  ActiveRecord::Base.filter_attributes |= %w[identity_issuer identity_subject]

  has_secure_password

  has_many :created_events, class_name: 'Event', foreign_key: :created_by_id, inverse_of: :created_by, dependent: :nullify

  has_many :event_participants, dependent: :destroy
  has_many :participating_events, through: :event_participants, source: :event

  has_many :group_members, dependent: :destroy
  has_many :groups, through: :group_members

  has_many :contacts, dependent: :destroy
  has_many :availability_profiles, through: :contacts
  has_many :linked_contacts, class_name: 'Contact', foreign_key: :linked_user_id, inverse_of: :linked_user, dependent: :nullify

  has_many :messages, dependent: :nullify
  has_many :notifications, dependent: :destroy
  has_many :push_subscriptions, dependent: :delete_all
  has_many :event_reminders, dependent: :destroy
  has_many :user_places, dependent: :destroy
  has_many :user_travel_routes, dependent: :destroy
  has_many :ai_user_preferences, dependent: :destroy

  has_many :ai_conversations, dependent: :destroy
  has_many :ai_recommendations, dependent: :destroy
  has_many :ai_recommendation_feedbacks, dependent: :destroy
  has_many :ai_policy_runs, dependent: :destroy
  has_many :ai_tool_invocations, dependent: :destroy
  has_many :ai_recommendation_impressions, dependent: :destroy
  has_many :ai_usage_events, dependent: :destroy
  has_many :problem_reports, dependent: :destroy

  scope :active, -> { where(status: 'active') }

  validates :name, presence: true
  validates :email, presence: true, uniqueness: true
  validates :status, inclusion: { in: SPECIALIST_STATUSES }
  validate :specialist_identity_pair_is_complete_and_nonblank
  validates :identity_subject,
            uniqueness: { scope: :identity_issuer, case_sensitive: true },
            if: :complete_nonblank_specialist_identity_pair?

  def display_name
    name.presence || email
  end

  def admin?
    return true if has_attribute?(:admin) && ActiveModel::Type::Boolean.new.cast(self[:admin])

    ENV.fetch('CHRONOFLOW_ADMIN_EMAILS', '')
       .split(',')
       .map { |value| value.to_s.strip.downcase }
       .reject(&:blank?)
       .include?(email.to_s.downcase)
  end

  def active_for_specialist?
    status == 'active'
  end

  private

  def specialist_identity_pair_is_complete_and_nonblank
    return if identity_issuer.nil? && identity_subject.nil?

    unless nonblank_specialist_identity_value?(identity_issuer)
      errors.add(:identity_issuer, 'must contain a non-whitespace character')
    end
    unless nonblank_specialist_identity_value?(identity_subject)
      errors.add(:identity_subject, 'must contain a non-whitespace character')
    end
  end

  def complete_nonblank_specialist_identity_pair?
    nonblank_specialist_identity_value?(identity_issuer) &&
      nonblank_specialist_identity_value?(identity_subject)
  end

  def nonblank_specialist_identity_value?(value)
    value.is_a?(String) && value.match?(/[^[:space:]]/)
  end
end
