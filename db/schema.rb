# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[7.1].define(version: 2026_12_31_040000) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "plpgsql"

  create_table "ai_context_access_logs", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "event_id"
    t.bigint "group_id"
    t.string "source_type", null: false
    t.string "permission_used", null: false
    t.string "masked_level"
    t.string "ai_context_mode", null: false
    t.string "request_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_context_mode", "permission_used"], name: "idx_ai_context_access_logs_mode_permission"
    t.index ["event_id"], name: "index_ai_context_access_logs_on_event_id"
    t.index ["group_id"], name: "index_ai_context_access_logs_on_group_id"
    t.index ["request_id", "event_id", "source_type"], name: "idx_ai_context_access_logs_request_event"
    t.index ["user_id", "created_at"], name: "idx_ai_context_access_logs_user_created"
    t.index ["user_id"], name: "index_ai_context_access_logs_on_user_id"
  end

  create_table "ai_conversations", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "scope_type", null: false
    t.bigint "group_id"
    t.datetime "last_used_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["group_id"], name: "index_ai_conversations_on_group_id"
    t.index ["user_id", "scope_type", "group_id"], name: "index_ai_conversations_on_user_scope_group", unique: true, where: "(group_id IS NOT NULL)"
    t.index ["user_id", "scope_type"], name: "index_ai_conversations_on_user_scope_home", unique: true, where: "(group_id IS NULL)"
    t.index ["user_id"], name: "index_ai_conversations_on_user_id"
  end

  create_table "ai_messages", force: :cascade do |t|
    t.bigint "ai_conversation_id", null: false
    t.integer "role", default: 0, null: false
    t.text "body", null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id", "created_at"], name: "index_ai_messages_on_conversation_and_created"
    t.index ["ai_conversation_id"], name: "index_ai_messages_on_ai_conversation_id"
  end

  create_table "ai_policy_runs", force: :cascade do |t|
    t.bigint "ai_conversation_id", null: false
    t.bigint "user_id", null: false
    t.bigint "group_id"
    t.string "scope_type", null: false
    t.string "provider", default: "rules-v4-work-intent", null: false
    t.string "policy_version"
    t.string "request_kind", default: "chat_message", null: false
    t.integer "duration_ms"
    t.text "user_message"
    t.text "assistant_message"
    t.jsonb "prompt_snapshot", default: {}, null: false
    t.jsonb "context_snapshot", default: {}, null: false
    t.jsonb "result_metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id", "created_at"], name: "index_ai_policy_runs_on_conversation_and_created"
    t.index ["ai_conversation_id"], name: "index_ai_policy_runs_on_ai_conversation_id"
    t.index ["group_id"], name: "index_ai_policy_runs_on_group_id"
    t.index ["provider", "policy_version"], name: "index_ai_policy_runs_on_provider_and_policy"
    t.index ["user_id", "created_at"], name: "index_ai_policy_runs_on_user_and_created"
    t.index ["user_id"], name: "index_ai_policy_runs_on_user_id"
  end

  create_table "ai_recommendation_feedbacks", force: :cascade do |t|
    t.bigint "ai_recommendation_id", null: false
    t.bigint "ai_conversation_id", null: false
    t.bigint "user_id", null: false
    t.integer "action", null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id"], name: "index_ai_recommendation_feedbacks_on_ai_conversation_id"
    t.index ["ai_recommendation_id", "created_at"], name: "index_ai_recommendation_feedbacks_on_recommendation_and_created"
    t.index ["ai_recommendation_id"], name: "index_ai_recommendation_feedbacks_on_ai_recommendation_id"
    t.index ["user_id"], name: "index_ai_recommendation_feedbacks_on_user_id"
  end

  create_table "ai_recommendation_impressions", force: :cascade do |t|
    t.bigint "ai_policy_run_id", null: false
    t.bigint "ai_conversation_id", null: false
    t.bigint "ai_recommendation_id"
    t.bigint "user_id", null: false
    t.bigint "group_id"
    t.integer "rank_position", default: 1, null: false
    t.string "kind", null: false
    t.string "recommendation_status", default: "pending", null: false
    t.string "interaction_label"
    t.datetime "interacted_at"
    t.string "title"
    t.datetime "start_at"
    t.datetime "end_at"
    t.jsonb "payload_snapshot", default: {}, null: false
    t.jsonb "features", default: {}, null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id"], name: "index_ai_recommendation_impressions_on_ai_conversation_id"
    t.index ["ai_policy_run_id", "rank_position"], name: "index_ai_recommendation_impressions_on_policy_and_rank"
    t.index ["ai_policy_run_id"], name: "index_ai_recommendation_impressions_on_ai_policy_run_id"
    t.index ["ai_recommendation_id", "created_at"], name: "index_ai_reco_impressions_on_recommendation_and_created"
    t.index ["ai_recommendation_id"], name: "index_ai_recommendation_impressions_on_ai_recommendation_id"
    t.index ["group_id"], name: "index_ai_recommendation_impressions_on_group_id"
    t.index ["interaction_label"], name: "index_ai_recommendation_impressions_on_interaction_label"
    t.index ["user_id", "created_at"], name: "index_ai_reco_impressions_on_user_and_created"
    t.index ["user_id"], name: "index_ai_recommendation_impressions_on_user_id"
  end

  create_table "ai_recommendations", force: :cascade do |t|
    t.bigint "ai_conversation_id", null: false
    t.bigint "user_id", null: false
    t.bigint "group_id"
    t.string "kind", null: false
    t.integer "status", default: 0, null: false
    t.string "title", null: false
    t.text "description"
    t.text "reason"
    t.datetime "start_at"
    t.datetime "end_at"
    t.boolean "all_day", default: false, null: false
    t.bigint "source_event_id"
    t.bigint "created_event_id"
    t.jsonb "payload", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id", "status", "created_at"], name: "index_ai_recommendations_on_conversation_status_created"
    t.index ["ai_conversation_id"], name: "index_ai_recommendations_on_ai_conversation_id"
    t.index ["created_event_id"], name: "index_ai_recommendations_on_created_event_id"
    t.index ["group_id"], name: "index_ai_recommendations_on_group_id"
    t.index ["kind"], name: "index_ai_recommendations_on_kind"
    t.index ["source_event_id"], name: "index_ai_recommendations_on_source_event_id"
    t.index ["user_id", "status"], name: "index_ai_recommendations_on_user_status"
    t.index ["user_id"], name: "index_ai_recommendations_on_user_id"
  end

  create_table "ai_tool_invocations", force: :cascade do |t|
    t.bigint "ai_policy_run_id", null: false
    t.bigint "ai_conversation_id", null: false
    t.bigint "user_id", null: false
    t.string "tool_name", null: false
    t.string "status", default: "success", null: false
    t.integer "position", default: 0, null: false
    t.integer "duration_ms"
    t.jsonb "input_payload", default: {}, null: false
    t.jsonb "output_payload", default: {}, null: false
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id"], name: "index_ai_tool_invocations_on_ai_conversation_id"
    t.index ["ai_policy_run_id", "position"], name: "index_ai_tool_invocations_on_policy_run_and_position"
    t.index ["ai_policy_run_id"], name: "index_ai_tool_invocations_on_ai_policy_run_id"
    t.index ["tool_name", "created_at"], name: "index_ai_tool_invocations_on_tool_and_created"
    t.index ["user_id"], name: "index_ai_tool_invocations_on_user_id"
  end

  create_table "ai_usage_events", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "ai_conversation_id"
    t.bigint "ai_policy_run_id"
    t.bigint "group_id"
    t.string "feature_key", default: "ai_chat", null: false
    t.string "route", default: "unknown", null: false
    t.string "provider", default: "unknown", null: false
    t.string "ai_model_name"
    t.string "ai_model_version"
    t.string "status", default: "success", null: false
    t.integer "input_chars", default: 0, null: false
    t.integer "output_chars", default: 0, null: false
    t.integer "recommendation_count", default: 0, null: false
    t.integer "latency_ms"
    t.integer "queue_ms"
    t.integer "inference_ms"
    t.decimal "estimated_cost", precision: 12, scale: 6
    t.string "error_class"
    t.text "error_message"
    t.string "request_id"
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_conversation_id"], name: "index_ai_usage_events_on_ai_conversation_id"
    t.index ["ai_policy_run_id"], name: "index_ai_usage_events_on_ai_policy_run_id"
    t.index ["group_id"], name: "index_ai_usage_events_on_group_id"
    t.index ["provider", "created_at"], name: "idx_ai_usage_events_provider_created"
    t.index ["request_id"], name: "index_ai_usage_events_on_request_id"
    t.index ["status", "created_at"], name: "idx_ai_usage_events_status_created"
    t.index ["user_id", "created_at"], name: "idx_ai_usage_events_user_created"
    t.index ["user_id"], name: "index_ai_usage_events_on_user_id"
  end

  create_table "ai_user_preferences", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "key", null: false
    t.text "value", null: false
    t.string "value_type"
    t.string "source", default: "ai", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "key"], name: "index_ai_user_preferences_on_user_id_and_key", unique: true
    t.index ["user_id"], name: "index_ai_user_preferences_on_user_id"
  end

  create_table "availability_profiles", force: :cascade do |t|
    t.bigint "contact_id", null: false
    t.integer "weekday", null: false
    t.integer "start_minute", null: false
    t.integer "end_minute", null: false
    t.integer "preference_kind", default: 0, null: false
    t.integer "source_kind", default: 0, null: false
    t.text "notes"
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["contact_id", "weekday", "start_minute", "end_minute", "preference_kind"], name: "index_availability_profiles_uniqueness", unique: true
    t.index ["contact_id", "weekday"], name: "index_availability_profiles_on_contact_id_and_weekday"
    t.index ["contact_id"], name: "index_availability_profiles_on_contact_id"
  end

  create_table "chat_rooms", force: :cascade do |t|
    t.string "chatable_type", null: false
    t.bigint "chatable_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["chatable_type", "chatable_id"], name: "index_chat_rooms_on_chatable", unique: true
  end

  create_table "contacts", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "linked_user_id"
    t.bigint "friendship_id"
    t.string "display_name", null: false
    t.integer "relation_type", default: 0, null: false
    t.integer "source_kind", default: 0, null: false
    t.text "notes"
    t.integer "preferred_duration_minutes"
    t.boolean "active", default: true, null: false
    t.string "timezone", default: "Asia/Tokyo", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["friendship_id"], name: "index_contacts_on_friendship_id"
    t.index ["linked_user_id"], name: "index_contacts_on_linked_user_id"
    t.index ["user_id", "display_name"], name: "index_contacts_on_user_id_and_display_name"
    t.index ["user_id", "linked_user_id"], name: "index_contacts_on_user_id_and_linked_user_id", unique: true
    t.index ["user_id"], name: "index_contacts_on_user_id"
  end

  create_table "direct_chats", force: :cascade do |t|
    t.bigint "user_a_id", null: false
    t.bigint "user_b_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_a_id", "user_b_id"], name: "index_direct_chats_on_user_a_id_and_user_b_id", unique: true
    t.index ["user_a_id"], name: "index_direct_chats_on_user_a_id"
    t.index ["user_b_id"], name: "index_direct_chats_on_user_b_id"
  end

  create_table "event_access_grants", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.string "principal_type", null: false
    t.bigint "principal_id", null: false
    t.string "permission", default: "free_busy", null: false
    t.bigint "granted_by_id"
    t.datetime "expires_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "principal_type", "principal_id"], name: "idx_event_access_grants_unique_principal", unique: true
    t.index ["event_id"], name: "index_event_access_grants_on_event_id"
    t.index ["expires_at"], name: "index_event_access_grants_on_expires_at"
    t.index ["granted_by_id"], name: "index_event_access_grants_on_granted_by_id"
    t.index ["principal_type", "principal_id"], name: "idx_event_access_grants_principal"
  end

  create_table "event_groups", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.bigint "group_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "group_id"], name: "index_event_groups_on_event_id_and_group_id", unique: true
    t.index ["event_id"], name: "index_event_groups_on_event_id"
    t.index ["group_id", "event_id"], name: "index_event_groups_on_group_id_and_event_id"
    t.index ["group_id"], name: "index_event_groups_on_group_id"
  end

  create_table "event_participants", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.bigint "user_id", null: false
    t.integer "source", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "user_id"], name: "index_event_participants_on_event_id_and_user_id", unique: true
    t.index ["event_id"], name: "index_event_participants_on_event_id"
    t.index ["user_id", "event_id"], name: "index_event_participants_on_user_id_and_event_id"
    t.index ["user_id"], name: "index_event_participants_on_user_id"
  end

  create_table "event_reminders", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "event_id", null: false
    t.datetime "remind_at", null: false
    t.integer "minutes_before", default: 30, null: false
    t.integer "status", default: 0, null: false
    t.datetime "delivered_at"
    t.jsonb "payload", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "user_id", "remind_at"], name: "index_event_reminders_unique_event_user_time", unique: true
    t.index ["event_id"], name: "index_event_reminders_on_event_id"
    t.index ["remind_at"], name: "index_pending_reminders_due", where: "(status = 0)"
    t.index ["user_id", "status", "remind_at"], name: "index_event_reminders_on_user_id_and_status_and_remind_at"
    t.index ["user_id"], name: "index_event_reminders_on_user_id"
  end

  create_table "event_requests", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.bigint "group_id", null: false
    t.bigint "target_user_id", null: false
    t.bigint "requested_by_id", null: false
    t.integer "status", default: 0, null: false
    t.text "note"
    t.datetime "responded_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "target_user_id"], name: "index_event_requests_on_event_id_and_target_user_id", unique: true
    t.index ["event_id"], name: "index_event_requests_on_event_id"
    t.index ["group_id"], name: "index_event_requests_on_group_id"
    t.index ["requested_by_id"], name: "index_event_requests_on_requested_by_id"
    t.index ["status"], name: "index_event_requests_on_status"
    t.index ["target_user_id"], name: "index_event_requests_on_target_user_id"
  end

  create_table "event_share_requests", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.bigint "requested_by_id", null: false
    t.string "target_type", null: false
    t.bigint "target_id", null: false
    t.integer "status", default: 0, null: false
    t.bigint "responded_by_id"
    t.datetime "responded_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["event_id", "target_type", "target_id"], name: "index_event_share_requests_uni", unique: true
    t.index ["event_id"], name: "index_event_share_requests_on_event_id"
    t.index ["requested_by_id"], name: "index_event_share_requests_on_requested_by_id"
    t.index ["responded_by_id"], name: "index_event_share_requests_on_responded_by_id"
    t.index ["target_type", "target_id"], name: "index_event_share_requests_target"
  end

  create_table "event_shares", force: :cascade do |t|
    t.bigint "event_id", null: false
    t.bigint "actor_id", null: false
    t.bigint "to_group_id"
    t.bigint "to_user_id"
    t.string "action", null: false
    t.json "payload", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["action"], name: "index_event_shares_on_action"
    t.index ["actor_id"], name: "index_event_shares_on_actor_id"
    t.index ["event_id", "created_at"], name: "index_event_shares_on_event_id_and_created_at"
    t.index ["event_id"], name: "index_event_shares_on_event_id"
    t.index ["to_group_id"], name: "index_event_shares_on_to_group_id"
    t.index ["to_user_id"], name: "index_event_shares_on_to_user_id"
  end

  create_table "event_types", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", null: false
    t.string "color"
    t.string "icon"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "name"], name: "index_event_types_on_user_id_and_name", unique: true
    t.index ["user_id"], name: "index_event_types_on_user_id"
  end

  create_table "events", force: :cascade do |t|
    t.string "title", null: false
    t.text "description"
    t.datetime "start_at", null: false
    t.datetime "end_at", null: false
    t.boolean "all_day", default: false, null: false
    t.bigint "created_by_id", null: false
    t.bigint "event_type_id"
    t.bigint "parent_id"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "location"
    t.string "color"
    t.index ["created_by_id"], name: "index_events_on_created_by_id"
    t.index ["end_at"], name: "index_events_on_end_at"
    t.index ["event_type_id"], name: "index_events_on_event_type_id"
    t.index ["parent_id"], name: "index_events_on_parent_id"
    t.index ["start_at"], name: "index_events_on_start_at"
  end

  create_table "friendships", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "friend_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["friend_id"], name: "index_friendships_on_friend_id"
    t.index ["user_id", "friend_id"], name: "index_friendships_on_user_id_and_friend_id", unique: true
    t.index ["user_id"], name: "index_friendships_on_user_id"
  end

  create_table "group_access_grants", force: :cascade do |t|
    t.bigint "group_id", null: false
    t.string "principal_type", null: false
    t.bigint "principal_id", null: false
    t.string "permission", default: "free_busy", null: false
    t.bigint "granted_by_id"
    t.datetime "expires_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["expires_at"], name: "index_group_access_grants_on_expires_at"
    t.index ["granted_by_id"], name: "index_group_access_grants_on_granted_by_id"
    t.index ["group_id", "principal_type", "principal_id"], name: "idx_group_access_grants_unique_principal", unique: true
    t.index ["group_id"], name: "index_group_access_grants_on_group_id"
    t.index ["principal_type", "principal_id"], name: "idx_group_access_grants_principal"
  end

  create_table "group_members", force: :cascade do |t|
    t.bigint "group_id", null: false
    t.bigint "user_id", null: false
    t.integer "role", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["group_id", "user_id"], name: "index_group_members_on_group_id_and_user_id", unique: true
    t.index ["group_id"], name: "index_group_members_on_group_id"
    t.index ["user_id"], name: "index_group_members_on_user_id"
  end

  create_table "groups", force: :cascade do |t|
    t.string "name", null: false
    t.integer "parent_id"
    t.integer "position", default: 0, null: false
    t.bigint "owner_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "ai_context_mode", default: "personal_simple", null: false
    t.string "inheritance_mode", default: "none", null: false
    t.index ["ai_context_mode"], name: "index_groups_on_ai_context_mode"
    t.index ["inheritance_mode"], name: "index_groups_on_inheritance_mode"
    t.index ["owner_id"], name: "index_groups_on_owner_id"
    t.index ["parent_id"], name: "index_groups_on_parent_id"
  end

  create_table "knowledge_chunks", force: :cascade do |t|
    t.bigint "knowledge_document_id", null: false
    t.string "public_id", limit: 64, null: false
    t.integer "sequence", null: false
    t.jsonb "section_path_json", default: [], null: false
    t.integer "page_number", null: false
    t.integer "character_start", null: false
    t.integer "character_end", null: false
    t.text "content", null: false
    t.string "content_sha256", limit: 64, null: false
    t.datetime "invalidated_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["knowledge_document_id", "character_start", "character_end"], name: "index_knowledge_chunks_on_document_interval", unique: true
    t.index ["knowledge_document_id", "sequence"], name: "index_knowledge_chunks_on_document_sequence", unique: true
    t.index ["knowledge_document_id"], name: "index_knowledge_chunks_on_knowledge_document_id"
    t.index ["public_id"], name: "index_knowledge_chunks_on_public_id", unique: true
    t.check_constraint "character_start >= 0 AND character_end > character_start AND (character_end - character_start) = char_length(content) AND char_length(content) <= 1200", name: "knowledge_chunks_interval_valid"
    t.check_constraint "content_sha256::text ~ '^[0-9a-f]{64}$'::text AND content_sha256::text = encode(sha256(convert_to(content, 'UTF8'::name)), 'hex'::text)", name: "knowledge_chunks_content_hash_matches"
    t.check_constraint "jsonb_typeof(section_path_json) = 'array'::text", name: "knowledge_chunks_section_path_array"
    t.check_constraint "sequence >= 0 AND page_number > 0", name: "knowledge_chunks_position_valid"
  end

  create_table "knowledge_documents", force: :cascade do |t|
    t.string "public_id", limit: 64, null: false
    t.string "series_ref", limit: 200, null: false
    t.string "document_version", limit: 200, null: false
    t.string "tenant_scope_ref", limit: 200, null: false
    t.string "user_scope_ref", limit: 200, null: false
    t.string "place_ref", limit: 200, null: false
    t.string "source_type", null: false
    t.string "visibility", default: "private", null: false
    t.string "title", limit: 500, null: false
    t.string "language", limit: 32, null: false
    t.string "status", default: "draft", null: false
    t.text "canonical_text", null: false
    t.string "content_sha256", limit: 64, null: false
    t.string "source_sha256", limit: 64, null: false
    t.string "source_timezone", limit: 100, null: false
    t.jsonb "source_temporal_json", default: {}, null: false
    t.datetime "issued_at"
    t.datetime "valid_from"
    t.datetime "valid_until"
    t.datetime "verified_at"
    t.datetime "verified_until"
    t.datetime "deleted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["public_id"], name: "index_knowledge_documents_on_public_id", unique: true
    t.index ["tenant_scope_ref", "user_scope_ref", "place_ref", "status"], name: "index_knowledge_documents_on_owner_place_status"
    t.index ["tenant_scope_ref", "user_scope_ref", "series_ref", "document_version"], name: "index_knowledge_documents_on_scoped_version", unique: true
    t.index ["tenant_scope_ref", "user_scope_ref", "series_ref"], name: "index_knowledge_documents_on_one_active_version", unique: true, where: "(((status)::text = 'active'::text) AND (deleted_at IS NULL))"
    t.check_constraint "(visibility::text = ANY (ARRAY['private'::character varying, 'tenant'::character varying]::text[])) AND (source_type::text <> 'user_note'::text OR visibility::text = 'private'::text)", name: "knowledge_documents_visibility_closed"
    t.check_constraint "char_length(canonical_text) > 0 AND POSITION((chr(13)) IN (canonical_text)) = 0", name: "knowledge_documents_canonical_text_valid"
    t.check_constraint "content_sha256::text = encode(sha256(convert_to(canonical_text, 'UTF8'::name)), 'hex'::text)", name: "knowledge_documents_content_hash_matches"
    t.check_constraint "content_sha256::text ~ '^[0-9a-f]{64}$'::text AND source_sha256::text ~ '^[0-9a-f]{64}$'::text", name: "knowledge_documents_hashes_valid"
    t.check_constraint "jsonb_typeof(source_temporal_json) = 'object'::text", name: "knowledge_documents_temporal_object"
    t.check_constraint "public_id::text ~ '[^[:space:]]'::text AND series_ref::text ~ '[^[:space:]]'::text AND document_version::text ~ '[^[:space:]]'::text AND tenant_scope_ref::text ~ '[^[:space:]]'::text AND user_scope_ref::text ~ '[^[:space:]]'::text AND place_ref::text ~ '[^[:space:]]'::text AND title::text ~ '[^[:space:]]'::text AND language::text ~ '[^[:space:]]'::text AND source_timezone::text ~ '[^[:space:]]'::text", name: "knowledge_documents_identity_nonblank"
    t.check_constraint "source_type::text = ANY (ARRAY['official_facility_document'::character varying, 'user_note'::character varying]::text[])", name: "knowledge_documents_source_type_closed"
    t.check_constraint "status::text = ANY (ARRAY['draft'::character varying, 'active'::character varying, 'superseded'::character varying, 'revoked'::character varying, 'expired'::character varying]::text[])", name: "knowledge_documents_status_closed"
    t.check_constraint "valid_from IS NULL OR (valid_until IS NULL OR valid_from < valid_until) AND (verified_until IS NULL OR valid_from < verified_until)", name: "knowledge_documents_effective_interval_ordered"
    t.check_constraint "valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from", name: "knowledge_documents_validity_ordered"
    t.check_constraint "verified_until IS NULL OR verified_at IS NULL OR verified_until > verified_at", name: "knowledge_documents_verification_ordered"
  end

  create_table "messages", force: :cascade do |t|
    t.bigint "chat_room_id", null: false
    t.bigint "user_id", null: false
    t.text "body", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["chat_room_id", "created_at"], name: "index_messages_on_chat_room_id_and_created_at"
    t.index ["chat_room_id"], name: "index_messages_on_chat_room_id"
    t.index ["user_id"], name: "index_messages_on_user_id"
  end

  create_table "notifications", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.integer "kind", default: 0, null: false
    t.json "payload", default: {}, null: false
    t.datetime "read_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "id"], name: "index_notifications_on_user_id_and_id"
    t.index ["user_id", "read_at"], name: "index_notifications_on_user_id_and_read_at"
    t.index ["user_id"], name: "index_notifications_on_user_id"
  end

  create_table "place_knowledge_links", force: :cascade do |t|
    t.bigint "knowledge_document_id", null: false
    t.string "tenant_scope_ref", limit: 200, null: false
    t.string "user_scope_ref", limit: 200, null: false
    t.string "place_ref", limit: 200, null: false
    t.string "knowledge_requirement", default: "optional", null: false
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["knowledge_document_id"], name: "index_place_knowledge_links_on_knowledge_document_id", unique: true
    t.index ["tenant_scope_ref", "user_scope_ref", "place_ref"], name: "index_place_knowledge_links_on_owner_place"
    t.check_constraint "knowledge_requirement::text = ANY (ARRAY['none'::character varying, 'optional'::character varying, 'required'::character varying]::text[])", name: "place_knowledge_links_requirement_closed"
    t.check_constraint "tenant_scope_ref::text ~ '[^[:space:]]'::text AND user_scope_ref::text ~ '[^[:space:]]'::text AND place_ref::text ~ '[^[:space:]]'::text", name: "place_knowledge_links_identity_nonblank"
  end

  create_table "problem_reports", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.bigint "ai_usage_event_id"
    t.bigint "ai_recommendation_id"
    t.string "status", default: "open", null: false
    t.string "priority", default: "normal", null: false
    t.string "category", default: "general", null: false
    t.string "subject", null: false
    t.text "body", null: false
    t.string "page_url"
    t.string "request_id"
    t.string "user_agent"
    t.text "admin_notes"
    t.datetime "resolved_at"
    t.jsonb "metadata", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["ai_recommendation_id"], name: "index_problem_reports_on_ai_recommendation_id"
    t.index ["ai_usage_event_id"], name: "index_problem_reports_on_ai_usage_event_id"
    t.index ["category", "created_at"], name: "idx_problem_reports_category_created"
    t.index ["request_id"], name: "index_problem_reports_on_request_id"
    t.index ["status", "created_at"], name: "idx_problem_reports_status_created"
    t.index ["user_id", "created_at"], name: "idx_problem_reports_user_created"
    t.index ["user_id"], name: "index_problem_reports_on_user_id"
  end

  create_table "push_deliveries", force: :cascade do |t|
    t.bigint "notification_id", null: false
    t.bigint "push_subscription_id", null: false
    t.datetime "available_at", null: false
    t.integer "attempts", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["available_at"], name: "index_push_deliveries_on_available_at"
    t.index ["notification_id", "push_subscription_id"], name: "idx_on_notification_id_push_subscription_id_e384100112", unique: true
    t.index ["push_subscription_id"], name: "index_push_deliveries_on_push_subscription_id"
  end

  create_table "push_subscriptions", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "endpoint_digest", null: false
    t.text "encrypted_subscription", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["endpoint_digest"], name: "index_push_subscriptions_on_endpoint_digest", unique: true
    t.index ["user_id"], name: "index_push_subscriptions_on_user_id"
  end

  create_table "secretary_creation_proposals", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "public_id", null: false
    t.uuid "home_subject", null: false
    t.string "identity_issuer", null: false
    t.string "identity_subject", null: false
    t.string "status", null: false
    t.integer "revision", default: 1, null: false
    t.datetime "expires_at", null: false
    t.jsonb "messages", default: [], null: false
    t.jsonb "details"
    t.string "content_digest"
    t.text "question"
    t.uuid "idempotency_key"
    t.uuid "result_id"
    t.bigint "created_event_id"
    t.datetime "completed_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["public_id"], name: "index_secretary_creation_proposals_on_public_id", unique: true
    t.index ["result_id"], name: "index_secretary_creation_proposals_on_result_id", unique: true
    t.index ["user_id", "idempotency_key"], name: "secretary_creation_actor_key", unique: true
    t.index ["user_id"], name: "index_secretary_creation_proposals_on_user_id"
    t.check_constraint "revision > 0", name: "secretary_creation_revision_positive"
    t.check_constraint "status::text = 'completed'::text AND idempotency_key IS NOT NULL AND result_id IS NOT NULL AND created_event_id IS NOT NULL AND completed_at IS NOT NULL AND details IS NOT NULL AND content_digest IS NOT NULL OR status::text <> 'completed'::text AND idempotency_key IS NULL AND result_id IS NULL AND created_event_id IS NULL AND completed_at IS NULL", name: "secretary_creation_receipt_complete"
    t.check_constraint "status::text = ANY (ARRAY['needs_clarification'::character varying, 'ready'::character varying, 'rejected'::character varying, 'completed'::character varying, 'cancelled'::character varying, 'expired'::character varying]::text[])", name: "secretary_creation_valid_status"
  end

  create_table "secretary_mutation_audits", force: :cascade do |t|
    t.bigint "secretary_mutation_proposal_id", null: false
    t.string "event_type", null: false
    t.integer "revision", null: false
    t.jsonb "payload", default: {}, null: false
    t.datetime "occurred_at", null: false
    t.datetime "created_at", null: false
    t.index ["secretary_mutation_proposal_id"], name: "idx_mutation_audits_proposal"
  end

  create_table "secretary_mutation_outbox_entries", force: :cascade do |t|
    t.bigint "secretary_mutation_proposal_id", null: false
    t.uuid "public_id", null: false
    t.string "event_type", null: false
    t.string "status", default: "pending", null: false
    t.jsonb "payload", default: {}, null: false
    t.datetime "occurred_at", null: false
    t.datetime "published_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["public_id"], name: "idx_mutation_outbox_public_id", unique: true
    t.index ["secretary_mutation_proposal_id"], name: "idx_mutation_outbox_proposal"
    t.check_constraint "status::text = ANY (ARRAY['pending'::character varying::text, 'published'::character varying::text, 'discarded'::character varying::text])", name: "secretary_mutation_outbox_status_closed"
  end

  create_table "secretary_mutation_proposals", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.uuid "public_id", null: false
    t.uuid "home_subject", null: false
    t.string "identity_issuer", null: false
    t.string "identity_subject", null: false
    t.string "operation", null: false
    t.string "locale", null: false
    t.string "time_zone", null: false
    t.string "status", null: false
    t.string "reason_code"
    t.integer "revision", default: 1, null: false
    t.datetime "execution_expires_at", null: false
    t.datetime "status_available_until", null: false
    t.datetime "receipt_detail_available_until"
    t.datetime "idempotency_available_until"
    t.jsonb "messages", default: [], null: false
    t.text "question"
    t.jsonb "candidate_mappings", default: [], null: false
    t.string "target_ref"
    t.bigint "target_event_id"
    t.string "target_version"
    t.string "relationship_fingerprint"
    t.jsonb "target_display"
    t.jsonb "before_snapshot"
    t.jsonb "after_snapshot"
    t.jsonb "changed_fields", default: [], null: false
    t.jsonb "planned_related_effects"
    t.string "content_digest"
    t.string "idempotency_key_digest"
    t.uuid "result_id"
    t.jsonb "receipt"
    t.jsonb "refresh_scope"
    t.datetime "completed_at"
    t.datetime "cancelled_at"
    t.datetime "conflicted_at"
    t.datetime "expired_at"
    t.integer "lock_version", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.datetime "status_purged_at"
    t.index ["public_id"], name: "index_secretary_mutation_proposals_on_public_id", unique: true
    t.index ["result_id"], name: "index_secretary_mutation_proposals_on_result_id", unique: true
    t.index ["status_available_until", "id"], name: "idx_mutation_proposals_pending_status_purge", where: "(status_purged_at IS NULL)"
    t.index ["target_event_id"], name: "index_secretary_mutation_proposals_on_target_event_id"
    t.index ["user_id", "idempotency_key_digest"], name: "secretary_mutation_actor_idempotency", unique: true, where: "(idempotency_key_digest IS NOT NULL)"
    t.index ["user_id"], name: "index_secretary_mutation_proposals_on_user_id"
    t.check_constraint "operation::text = ANY (ARRAY['event.update'::character varying::text, 'event.delete'::character varying::text])", name: "secretary_mutation_flow_operation"
    t.check_constraint "revision > 0", name: "secretary_mutation_revision_positive"
    t.check_constraint "status::text = ANY (ARRAY['needs_target'::character varying::text, 'needs_clarification'::character varying::text, 'ready'::character varying::text, 'rejected'::character varying::text, 'completed'::character varying::text, 'completed_tombstone'::character varying::text, 'cancelled'::character varying::text, 'expired'::character varying::text, 'conflicted'::character varying::text])", name: "secretary_mutation_status_closed"
  end

  create_table "user_places", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "kind", null: false
    t.string "label", null: false
    t.string "place_name", null: false
    t.string "address_text"
    t.text "notes"
    t.string "source", default: "ai", null: false
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "active"], name: "index_user_places_on_user_id_and_active"
    t.index ["user_id", "kind"], name: "index_user_places_on_user_id_and_kind"
    t.index ["user_id"], name: "index_user_places_on_user_id"
  end

  create_table "user_travel_routes", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "origin_name", null: false
    t.string "origin_kind"
    t.string "destination_name", null: false
    t.integer "travel_minutes", null: false
    t.string "transport_mode"
    t.integer "arrival_buffer_minutes"
    t.text "notes"
    t.string "source", default: "ai", null: false
    t.boolean "active", default: true, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "active"], name: "index_user_travel_routes_on_user_id_and_active"
    t.index ["user_id", "origin_name", "destination_name"], name: "idx_user_travel_routes_on_user_origin_destination"
    t.index ["user_id"], name: "index_user_travel_routes_on_user_id"
  end

  create_table "users", force: :cascade do |t|
    t.string "email", null: false
    t.string "name"
    t.string "password_digest", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "admin", default: false, null: false
    t.string "identity_issuer"
    t.string "identity_subject"
    t.string "status", default: "active", null: false
    t.index ["admin"], name: "index_users_on_admin"
    t.index ["email"], name: "index_users_on_email", unique: true
    t.index ["identity_issuer", "identity_subject"], name: "index_users_on_identity_issuer_and_subject_unique", unique: true, where: "((identity_issuer IS NOT NULL) AND (identity_subject IS NOT NULL))"
    t.check_constraint "identity_issuer IS NULL AND identity_subject IS NULL OR identity_issuer IS NOT NULL AND identity_subject IS NOT NULL AND identity_issuer::text ~ '[^[:space:]]'::text AND identity_subject::text ~ '[^[:space:]]'::text", name: "users_identity_pair_complete_and_nonblank"
    t.check_constraint "status::text = ANY (ARRAY['active'::character varying, 'suspended'::character varying]::text[])", name: "users_status_active_or_suspended"
  end

  add_foreign_key "ai_context_access_logs", "events", on_delete: :nullify
  add_foreign_key "ai_context_access_logs", "groups"
  add_foreign_key "ai_context_access_logs", "users"
  add_foreign_key "ai_conversations", "groups"
  add_foreign_key "ai_conversations", "users"
  add_foreign_key "ai_messages", "ai_conversations"
  add_foreign_key "ai_policy_runs", "ai_conversations"
  add_foreign_key "ai_policy_runs", "groups"
  add_foreign_key "ai_policy_runs", "users"
  add_foreign_key "ai_recommendation_feedbacks", "ai_conversations"
  add_foreign_key "ai_recommendation_feedbacks", "ai_recommendations"
  add_foreign_key "ai_recommendation_feedbacks", "users"
  add_foreign_key "ai_recommendation_impressions", "ai_conversations"
  add_foreign_key "ai_recommendation_impressions", "ai_policy_runs"
  add_foreign_key "ai_recommendation_impressions", "ai_recommendations"
  add_foreign_key "ai_recommendation_impressions", "groups"
  add_foreign_key "ai_recommendation_impressions", "users"
  add_foreign_key "ai_recommendations", "ai_conversations"
  add_foreign_key "ai_recommendations", "events", column: "created_event_id", on_delete: :nullify
  add_foreign_key "ai_recommendations", "events", column: "source_event_id", on_delete: :nullify
  add_foreign_key "ai_recommendations", "groups"
  add_foreign_key "ai_recommendations", "users"
  add_foreign_key "ai_tool_invocations", "ai_conversations"
  add_foreign_key "ai_tool_invocations", "ai_policy_runs"
  add_foreign_key "ai_tool_invocations", "users"
  add_foreign_key "ai_usage_events", "ai_conversations"
  add_foreign_key "ai_usage_events", "ai_policy_runs"
  add_foreign_key "ai_usage_events", "groups"
  add_foreign_key "ai_usage_events", "users"
  add_foreign_key "ai_user_preferences", "users"
  add_foreign_key "availability_profiles", "contacts"
  add_foreign_key "contacts", "friendships"
  add_foreign_key "contacts", "users"
  add_foreign_key "contacts", "users", column: "linked_user_id"
  add_foreign_key "direct_chats", "users", column: "user_a_id"
  add_foreign_key "direct_chats", "users", column: "user_b_id"
  add_foreign_key "event_access_grants", "events", on_delete: :cascade
  add_foreign_key "event_access_grants", "users", column: "granted_by_id"
  add_foreign_key "event_groups", "events"
  add_foreign_key "event_groups", "groups"
  add_foreign_key "event_participants", "events"
  add_foreign_key "event_participants", "users"
  add_foreign_key "event_reminders", "events"
  add_foreign_key "event_reminders", "users"
  add_foreign_key "event_requests", "events"
  add_foreign_key "event_requests", "groups"
  add_foreign_key "event_requests", "users", column: "requested_by_id"
  add_foreign_key "event_requests", "users", column: "target_user_id"
  add_foreign_key "event_share_requests", "events"
  add_foreign_key "event_share_requests", "users", column: "requested_by_id"
  add_foreign_key "event_share_requests", "users", column: "responded_by_id"
  add_foreign_key "event_shares", "events"
  add_foreign_key "event_shares", "groups", column: "to_group_id"
  add_foreign_key "event_shares", "users", column: "actor_id"
  add_foreign_key "event_shares", "users", column: "to_user_id"
  add_foreign_key "event_types", "users"
  add_foreign_key "events", "event_types"
  add_foreign_key "events", "events", column: "parent_id"
  add_foreign_key "events", "users", column: "created_by_id"
  add_foreign_key "friendships", "users"
  add_foreign_key "friendships", "users", column: "friend_id"
  add_foreign_key "group_access_grants", "groups"
  add_foreign_key "group_access_grants", "users", column: "granted_by_id"
  add_foreign_key "group_members", "groups"
  add_foreign_key "group_members", "users"
  add_foreign_key "groups", "users", column: "owner_id"
  add_foreign_key "knowledge_chunks", "knowledge_documents", on_delete: :cascade
  add_foreign_key "messages", "chat_rooms"
  add_foreign_key "messages", "users"
  add_foreign_key "notifications", "users"
  add_foreign_key "place_knowledge_links", "knowledge_documents", on_delete: :cascade
  add_foreign_key "problem_reports", "ai_recommendations"
  add_foreign_key "problem_reports", "ai_usage_events"
  add_foreign_key "problem_reports", "users"
  add_foreign_key "push_deliveries", "notifications", on_delete: :cascade
  add_foreign_key "push_deliveries", "push_subscriptions", on_delete: :cascade
  add_foreign_key "push_subscriptions", "users", on_delete: :cascade
  add_foreign_key "secretary_creation_proposals", "users", on_delete: :cascade
  add_foreign_key "secretary_mutation_audits", "secretary_mutation_proposals", on_delete: :cascade
  add_foreign_key "secretary_mutation_outbox_entries", "secretary_mutation_proposals", on_delete: :cascade
  add_foreign_key "secretary_mutation_proposals", "events", column: "target_event_id", on_delete: :nullify
  add_foreign_key "secretary_mutation_proposals", "users", on_delete: :cascade
  add_foreign_key "user_places", "users"
  add_foreign_key "user_travel_routes", "users"
end
