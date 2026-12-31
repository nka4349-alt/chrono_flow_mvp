# frozen_string_literal: true

class PushSubscription < ApplicationRecord
  class Invalid < StandardError; end
  class Conflict < StandardError; end

  belongs_to :user
  self.filter_attributes += %i[endpoint_digest encrypted_subscription]
  MAX_PER_USER = 12

  # Never accept a client-provided URL as a general-purpose HTTP destination.
  # WebPush::Request does not follow redirects.
  def self.valid_endpoint?(value)
    return false unless value.is_a?(String) && value.bytesize.between?(1, 4096)

    uri = URI.parse(value)
    return false unless uri.is_a?(URI::HTTPS) && uri.port == 443 && uri.userinfo.nil? && uri.fragment.nil?
    return false if uri.path.length < 2 || uri.path.match?(%r{(?:^|/)\.{1,2}(?:/|$)})

    case uri.host
    when 'fcm.googleapis.com' then uri.path.start_with?('/fcm/send/', '/wp/')
    when 'updates.push.services.mozilla.com' then uri.path.start_with?('/wpush/')
    when 'web.push.apple.com' then true
    when /\A[a-z0-9-]+\.notify\.windows\.com\z/ then uri.path.start_with?('/w/')
    else false
    end
  rescue URI::InvalidURIError
    false
  end

  def self.vapid
    {
      public_key: ENV['WEB_PUSH_PUBLIC_KEY'],
      private_key: ENV['WEB_PUSH_PRIVATE_KEY'],
      subject: ENV['WEB_PUSH_SUBJECT']
    }
  end

  def self.configured?
    options = vapid
    return false if options.values.any?(&:blank?)
    return false unless options[:subject].match?(%r{\A(?:mailto:[^@\s]+@[^@\s]+|https://[^\s]+)\z})

    WebPush::VapidKey.from_keys(options[:public_key], options[:private_key]).curve.check_key
  rescue OpenSSL::OpenSSLError, ArgumentError
    false
  end

  def self.register!(user, attributes, previous_id:)
    endpoint = attributes[:endpoint]
    raise Invalid unless valid_endpoint?(endpoint)

    key = attributes.dig(:keys, :p256dh)
    auth = attributes.dig(:keys, :auth)
    raise Invalid unless key.is_a?(String) && key.bytesize.between?(87, 88)
    raise Invalid unless auth.is_a?(String) && auth.bytesize.between?(22, 24)
    point = Base64.urlsafe_decode64(key)
    raise Invalid unless point.bytesize == 65 && point.getbyte(0) == 4 && Base64.urlsafe_decode64(auth).bytesize == 16
    group = OpenSSL::PKey::EC::Group.new('prime256v1')
    raise Invalid unless OpenSSL::PKey::EC::Point.new(group, OpenSSL::BN.new(point, 2)).on_curve?

    user.with_lock do
      raise Invalid unless user.active_for_specialist?

      digest = Digest::SHA256.hexdigest(endpoint)
      record = user.push_subscriptions.find_or_initialize_by(endpoint_digest: digest)
      user.push_subscriptions.where(id: previous_id).delete_all if previous_id && previous_id != record.id
      raise Invalid if record.new_record? && user.push_subscriptions.count >= MAX_PER_USER

      record.encrypted_subscription = encryptor.encrypt_and_sign(
        { endpoint: endpoint, p256dh: key, auth: auth }, purpose: "push:#{user.id}:#{digest}"
      )
      record.save!
      record
    end
  rescue ActiveRecord::RecordNotUnique
    raise Conflict
  rescue OpenSSL::OpenSSLError, ArgumentError, TypeError
    raise Invalid
  end

  def credentials
    data = self.class.encryptor.decrypt_and_verify(
      encrypted_subscription, purpose: "push:#{user_id}:#{endpoint_digest}"
    )
    raise Invalid unless data && self.class.valid_endpoint?(data['endpoint'])

    data.symbolize_keys
  end

  def self.encryptor
    secret = Rails.application.key_generator.generate_key('chronoflow/push-subscription/v1', 32)
    ActiveSupport::MessageEncryptor.new(secret, cipher: 'aes-256-gcm', serializer: JSON)
  end
end
