
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "activity_logs": {
                  Row: {
                    "action": string,"actor_id": string | null,"actor_type": string,"created_at": string,"entity_id": string | null,"entity_type": string | null,"id": string,"ip_address": unknown,"metadata": NonNullable<Json>,"user_agent": string | null,"workspace_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"actor_type": string,"created_at"?: string,"entity_id"?: string | null,"entity_type"?: string | null,"id"?: string,"ip_address"?: unknown,"metadata"?: NonNullable<Json>,"user_agent"?: string | null,"workspace_id"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"actor_type"?: string,"created_at"?: string,"entity_id"?: string | null,"entity_type"?: string | null,"id"?: string,"ip_address"?: unknown,"metadata"?: NonNullable<Json>,"user_agent"?: string | null,"workspace_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "activity_logs_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "activity_logs_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"ai_generations": {
                  Row: {
                    "created_at": string,"credits_used": number,"error_message": string | null,"finish_reason": string | null,"id": string,"input": NonNullable<Json>,"input_tokens": number | null,"kind": string,"latency_ms": number | null,"model": string,"output": Json | null,"output_tokens": number | null,"prompt_version": string,"provider": string,"provider_request_id": string | null,"repaired": boolean,"status": string,"user_id": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"credits_used"?: number,"error_message"?: string | null,"finish_reason"?: string | null,"id"?: string,"input": NonNullable<Json>,"input_tokens"?: number | null,"kind": string,"latency_ms"?: number | null,"model": string,"output"?: Json | null,"output_tokens"?: number | null,"prompt_version": string,"provider": string,"provider_request_id"?: string | null,"repaired"?: boolean,"status": string,"user_id"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"credits_used"?: number,"error_message"?: string | null,"finish_reason"?: string | null,"id"?: string,"input"?: NonNullable<Json>,"input_tokens"?: number | null,"kind"?: string,"latency_ms"?: number | null,"model"?: string,"output"?: Json | null,"output_tokens"?: number | null,"prompt_version"?: string,"provider"?: string,"provider_request_id"?: string | null,"repaired"?: boolean,"status"?: string,"user_id"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_generations_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_generations_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"ai_reply_suggestions": {
                  Row: {
                    "ai_generation_id": string | null,"automation_run_id": string | null,"comment_id": string | null,"conversation_id": string | null,"created_at": string,"expires_at": string | null,"final_text": string | null,"id": string,"reviewed_at": string | null,"reviewed_by": string | null,"sent_at": string | null,"status": string,"suggested_text": string,"target_type": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "ai_generation_id"?: string | null,"automation_run_id"?: string | null,"comment_id"?: string | null,"conversation_id"?: string | null,"created_at"?: string,"expires_at"?: string | null,"final_text"?: string | null,"id"?: string,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sent_at"?: string | null,"status"?: string,"suggested_text": string,"target_type": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "ai_generation_id"?: string | null,"automation_run_id"?: string | null,"comment_id"?: string | null,"conversation_id"?: string | null,"created_at"?: string,"expires_at"?: string | null,"final_text"?: string | null,"id"?: string,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sent_at"?: string | null,"status"?: string,"suggested_text"?: string,"target_type"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_reply_suggestions_ai_generation_id_fkey"
      columns: ["ai_generation_id"]
isOneToOne: false
      referencedRelation: "ai_generations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_reply_suggestions_automation_run_id_fkey"
      columns: ["automation_run_id"]
isOneToOne: false
      referencedRelation: "automation_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_reply_suggestions_comment_id_fkey"
      columns: ["comment_id"]
isOneToOne: false
      referencedRelation: "comments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_reply_suggestions_conversation_id_fkey"
      columns: ["conversation_id"]
isOneToOne: false
      referencedRelation: "conversations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_reply_suggestions_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ai_reply_suggestions_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"analytics_snapshots": {
                  Row: {
                    "captured_at": string,"clicks": number | null,"comments_count": number | null,"created_at": string,"engagement_rate": number | null,"followers": number | null,"id": string,"impressions": number | null,"likes": number | null,"platform": string,"post_variant_id": string | null,"raw_metrics": NonNullable<Json>,"reach": number | null,"saves": number | null,"scope": string,"shares": number | null,"snapshot_date": string,"social_account_id": string,"updated_at": string,"views": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "captured_at"?: string,"clicks"?: number | null,"comments_count"?: number | null,"created_at"?: string,"engagement_rate"?: number | null,"followers"?: number | null,"id"?: string,"impressions"?: number | null,"likes"?: number | null,"platform": string,"post_variant_id"?: string | null,"raw_metrics"?: NonNullable<Json>,"reach"?: number | null,"saves"?: number | null,"scope": string,"shares"?: number | null,"snapshot_date": string,"social_account_id": string,"updated_at"?: string,"views"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "captured_at"?: string,"clicks"?: number | null,"comments_count"?: number | null,"created_at"?: string,"engagement_rate"?: number | null,"followers"?: number | null,"id"?: string,"impressions"?: number | null,"likes"?: number | null,"platform"?: string,"post_variant_id"?: string | null,"raw_metrics"?: NonNullable<Json>,"reach"?: number | null,"saves"?: number | null,"scope"?: string,"shares"?: number | null,"snapshot_date"?: string,"social_account_id"?: string,"updated_at"?: string,"views"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "analytics_snapshots_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "analytics_snapshots_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "analytics_snapshots_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"automation_runs": {
                  Row: {
                    "available_at": string | null,"created_at": string,"dedupe_key": string,"error_message": string | null,"finished_at": string | null,"id": string,"locked_by": string | null,"started_at": string | null,"status": string,"steps": NonNullable<Json>,"trigger_event": NonNullable<Json>,"updated_at": string,"workflow_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "available_at"?: string | null,"created_at"?: string,"dedupe_key": string,"error_message"?: string | null,"finished_at"?: string | null,"id"?: string,"locked_by"?: string | null,"started_at"?: string | null,"status"?: string,"steps"?: NonNullable<Json>,"trigger_event": NonNullable<Json>,"updated_at"?: string,"workflow_id": string,"workspace_id": string
                  }
                  Update: {
                    "available_at"?: string | null,"created_at"?: string,"dedupe_key"?: string,"error_message"?: string | null,"finished_at"?: string | null,"id"?: string,"locked_by"?: string | null,"started_at"?: string | null,"status"?: string,"steps"?: NonNullable<Json>,"trigger_event"?: NonNullable<Json>,"updated_at"?: string,"workflow_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "automation_runs_workflow_fkey"
      columns: ["workspace_id","workflow_id"]
isOneToOne: false
      referencedRelation: "automation_workflows"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "automation_runs_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"automation_workflows": {
                  Row: {
                    "actions": NonNullable<Json>,"auto_send_daily_cap": number | null,"auto_send_enabled": boolean,"auto_send_enabled_at": string | null,"auto_send_enabled_by": string | null,"conditions": NonNullable<Json>,"consecutive_failures": number,"created_at": string,"created_by": string | null,"definition_version": number,"description": string | null,"id": string,"last_run_at": string | null,"name": string,"requires_approval": boolean,"status": string,"trigger_config": NonNullable<Json>,"trigger_type": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actions"?: NonNullable<Json>,"auto_send_daily_cap"?: number | null,"auto_send_enabled"?: boolean,"auto_send_enabled_at"?: string | null,"auto_send_enabled_by"?: string | null,"conditions"?: NonNullable<Json>,"consecutive_failures"?: number,"created_at"?: string,"created_by"?: string | null,"definition_version"?: number,"description"?: string | null,"id"?: string,"last_run_at"?: string | null,"name": string,"requires_approval"?: boolean,"status"?: string,"trigger_config"?: NonNullable<Json>,"trigger_type": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "actions"?: NonNullable<Json>,"auto_send_daily_cap"?: number | null,"auto_send_enabled"?: boolean,"auto_send_enabled_at"?: string | null,"auto_send_enabled_by"?: string | null,"conditions"?: NonNullable<Json>,"consecutive_failures"?: number,"created_at"?: string,"created_by"?: string | null,"definition_version"?: number,"description"?: string | null,"id"?: string,"last_run_at"?: string | null,"name"?: string,"requires_approval"?: boolean,"status"?: string,"trigger_config"?: NonNullable<Json>,"trigger_type"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "automation_workflows_auto_send_enabled_by_fkey"
      columns: ["auto_send_enabled_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "automation_workflows_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "automation_workflows_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"comments": {
                  Row: {
                    "assigned_to": string | null,"author_avatar_url": string | null,"author_external_id": string | null,"author_name": string | null,"body": string,"created_at": string,"direction": string,"external_comment_id": string,"external_parent_id": string | null,"external_post_id": string,"id": string,"is_hidden": boolean,"parent_comment_id": string | null,"platform": string,"platform_created_at": string,"post_variant_id": string | null,"replied_by": string | null,"sentiment": string | null,"sentiment_score": number | null,"social_account_id": string,"status": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_to"?: string | null,"author_avatar_url"?: string | null,"author_external_id"?: string | null,"author_name"?: string | null,"body": string,"created_at"?: string,"direction": string,"external_comment_id": string,"external_parent_id"?: string | null,"external_post_id": string,"id"?: string,"is_hidden"?: boolean,"parent_comment_id"?: string | null,"platform": string,"platform_created_at": string,"post_variant_id"?: string | null,"replied_by"?: string | null,"sentiment"?: string | null,"sentiment_score"?: number | null,"social_account_id": string,"status"?: string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "assigned_to"?: string | null,"author_avatar_url"?: string | null,"author_external_id"?: string | null,"author_name"?: string | null,"body"?: string,"created_at"?: string,"direction"?: string,"external_comment_id"?: string,"external_parent_id"?: string | null,"external_post_id"?: string,"id"?: string,"is_hidden"?: boolean,"parent_comment_id"?: string | null,"platform"?: string,"platform_created_at"?: string,"post_variant_id"?: string | null,"replied_by"?: string | null,"sentiment"?: string | null,"sentiment_score"?: number | null,"social_account_id"?: string,"status"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "comments_assigned_to_fkey"
      columns: ["assigned_to"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_parent_comment_id_fkey"
      columns: ["parent_comment_id"]
isOneToOne: false
      referencedRelation: "comments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "comments_replied_by_fkey"
      columns: ["replied_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "comments_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"conversations": {
                  Row: {
                    "assigned_to": string | null,"created_at": string,"external_conversation_id": string,"id": string,"last_inbound_at": string | null,"last_message_at": string | null,"last_message_preview": string | null,"participant_avatar_url": string | null,"participant_external_id": string | null,"participant_name": string | null,"platform": string,"reply_window_expires_at": string | null,"social_account_id": string,"status": string,"unread_count": number,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_to"?: string | null,"created_at"?: string,"external_conversation_id": string,"id"?: string,"last_inbound_at"?: string | null,"last_message_at"?: string | null,"last_message_preview"?: string | null,"participant_avatar_url"?: string | null,"participant_external_id"?: string | null,"participant_name"?: string | null,"platform": string,"reply_window_expires_at"?: string | null,"social_account_id": string,"status"?: string,"unread_count"?: number,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "assigned_to"?: string | null,"created_at"?: string,"external_conversation_id"?: string,"id"?: string,"last_inbound_at"?: string | null,"last_message_at"?: string | null,"last_message_preview"?: string | null,"participant_avatar_url"?: string | null,"participant_external_id"?: string | null,"participant_name"?: string | null,"platform"?: string,"reply_window_expires_at"?: string | null,"social_account_id"?: string,"status"?: string,"unread_count"?: number,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "conversations_assigned_to_fkey"
      columns: ["assigned_to"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "conversations_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "conversations_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"media_assets": {
                  Row: {
                    "alt_text": string | null,"bucket": string,"checksum_sha256": string | null,"created_at": string,"deleted_at": string | null,"duration_ms": number | null,"file_name": string,"folder": string,"height": number | null,"id": string,"kind": string,"mime_type": string,"size_bytes": number,"status": string,"storage_path": string,"tags": (string)[],"updated_at": string,"uploaded_by": string | null,"width": number | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "alt_text"?: string | null,"bucket"?: string,"checksum_sha256"?: string | null,"created_at"?: string,"deleted_at"?: string | null,"duration_ms"?: number | null,"file_name": string,"folder"?: string,"height"?: number | null,"id"?: string,"kind": string,"mime_type": string,"size_bytes": number,"status"?: string,"storage_path": string,"tags"?: (string)[],"updated_at"?: string,"uploaded_by"?: string | null,"width"?: number | null,"workspace_id": string
                  }
                  Update: {
                    "alt_text"?: string | null,"bucket"?: string,"checksum_sha256"?: string | null,"created_at"?: string,"deleted_at"?: string | null,"duration_ms"?: number | null,"file_name"?: string,"folder"?: string,"height"?: number | null,"id"?: string,"kind"?: string,"mime_type"?: string,"size_bytes"?: number,"status"?: string,"storage_path"?: string,"tags"?: (string)[],"updated_at"?: string,"uploaded_by"?: string | null,"width"?: number | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_assets_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_assets_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"messages": {
                  Row: {
                    "attachments": NonNullable<Json>,"body": string | null,"conversation_id": string,"created_at": string,"direction": string,"error_message": string | null,"external_message_id": string | null,"id": string,"message_type": string,"platform_created_at": string | null,"sender_type": string,"sent_by": string | null,"status": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attachments"?: NonNullable<Json>,"body"?: string | null,"conversation_id": string,"created_at"?: string,"direction": string,"error_message"?: string | null,"external_message_id"?: string | null,"id"?: string,"message_type"?: string,"platform_created_at"?: string | null,"sender_type": string,"sent_by"?: string | null,"status": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "attachments"?: NonNullable<Json>,"body"?: string | null,"conversation_id"?: string,"created_at"?: string,"direction"?: string,"error_message"?: string | null,"external_message_id"?: string | null,"id"?: string,"message_type"?: string,"platform_created_at"?: string | null,"sender_type"?: string,"sent_by"?: string | null,"status"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "messages_conversation_fkey"
      columns: ["workspace_id","conversation_id"]
isOneToOne: false
      referencedRelation: "conversations"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "messages_sent_by_fkey"
      columns: ["sent_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "messages_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "action_url": string | null,"body": string | null,"created_at": string,"dedupe_key": string | null,"entity_id": string | null,"entity_type": string | null,"id": string,"read_at": string | null,"severity": string,"title": string,"type": string,"updated_at": string,"user_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action_url"?: string | null,"body"?: string | null,"created_at"?: string,"dedupe_key"?: string | null,"entity_id"?: string | null,"entity_type"?: string | null,"id"?: string,"read_at"?: string | null,"severity"?: string,"title": string,"type": string,"updated_at"?: string,"user_id": string,"workspace_id": string
                  }
                  Update: {
                    "action_url"?: string | null,"body"?: string | null,"created_at"?: string,"dedupe_key"?: string | null,"entity_id"?: string | null,"entity_type"?: string | null,"id"?: string,"read_at"?: string | null,"severity"?: string,"title"?: string,"type"?: string,"updated_at"?: string,"user_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"oauth_states": {
                  Row: {
                    "code_verifier_ciphertext": string | null,"consumed_at": string | null,"created_at": string,"expires_at": string,"id": string,"pending_payload_ciphertext": string | null,"platform": string,"redirect_to": string | null,"state_hash": string,"updated_at": string,"user_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code_verifier_ciphertext"?: string | null,"consumed_at"?: string | null,"created_at"?: string,"expires_at"?: string,"id"?: string,"pending_payload_ciphertext"?: string | null,"platform": string,"redirect_to"?: string | null,"state_hash": string,"updated_at"?: string,"user_id": string,"workspace_id": string
                  }
                  Update: {
                    "code_verifier_ciphertext"?: string | null,"consumed_at"?: string | null,"created_at"?: string,"expires_at"?: string,"id"?: string,"pending_payload_ciphertext"?: string | null,"platform"?: string,"redirect_to"?: string | null,"state_hash"?: string,"updated_at"?: string,"user_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "oauth_states_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "oauth_states_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"post_media": {
                  Row: {
                    "alt_text": string | null,"created_at": string,"id": string,"media_asset_id": string,"position": number,"post_id": string,"post_variant_id": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "alt_text"?: string | null,"created_at"?: string,"id"?: string,"media_asset_id": string,"position"?: number,"post_id": string,"post_variant_id"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "alt_text"?: string | null,"created_at"?: string,"id"?: string,"media_asset_id"?: string,"position"?: number,"post_id"?: string,"post_variant_id"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "post_media_media_asset_fkey"
      columns: ["workspace_id","media_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "post_media_post_fkey"
      columns: ["workspace_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "post_media_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "post_media_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"post_variants": {
                  Row: {
                    "content": string | null,"created_at": string,"error_code": string | null,"error_message": string | null,"external_post_id": string | null,"external_post_url": string | null,"id": string,"platform": string,"platform_options": NonNullable<Json>,"post_id": string,"published_at": string | null,"social_account_id": string,"status": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content"?: string | null,"created_at"?: string,"error_code"?: string | null,"error_message"?: string | null,"external_post_id"?: string | null,"external_post_url"?: string | null,"id"?: string,"platform": string,"platform_options"?: NonNullable<Json>,"post_id": string,"published_at"?: string | null,"social_account_id": string,"status"?: string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "content"?: string | null,"created_at"?: string,"error_code"?: string | null,"error_message"?: string | null,"external_post_id"?: string | null,"external_post_url"?: string | null,"id"?: string,"platform"?: string,"platform_options"?: NonNullable<Json>,"post_id"?: string,"published_at"?: string | null,"social_account_id"?: string,"status"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "post_variants_post_fkey"
      columns: ["workspace_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "post_variants_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "post_variants_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"posts": {
                  Row: {
                    "ai_generation_id": string | null,"approved_at": string | null,"approved_by": string | null,"author_id": string | null,"campaign_label": string | null,"content": string,"created_at": string,"deleted_at": string | null,"id": string,"link_url": string | null,"published_at": string | null,"rejected_at": string | null,"rejected_by": string | null,"rejection_reason": string | null,"scheduled_at": string | null,"source": string,"status": string,"timezone": string | null,"title": string | null,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "ai_generation_id"?: string | null,"approved_at"?: string | null,"approved_by"?: string | null,"author_id"?: string | null,"campaign_label"?: string | null,"content"?: string,"created_at"?: string,"deleted_at"?: string | null,"id"?: string,"link_url"?: string | null,"published_at"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"scheduled_at"?: string | null,"source"?: string,"status"?: string,"timezone"?: string | null,"title"?: string | null,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "ai_generation_id"?: string | null,"approved_at"?: string | null,"approved_by"?: string | null,"author_id"?: string | null,"campaign_label"?: string | null,"content"?: string,"created_at"?: string,"deleted_at"?: string | null,"id"?: string,"link_url"?: string | null,"published_at"?: string | null,"rejected_at"?: string | null,"rejected_by"?: string | null,"rejection_reason"?: string | null,"scheduled_at"?: string | null,"source"?: string,"status"?: string,"timezone"?: string | null,"title"?: string | null,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "posts_ai_generation_id_fkey"
      columns: ["ai_generation_id"]
isOneToOne: false
      referencedRelation: "ai_generations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "posts_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "posts_author_id_fkey"
      columns: ["author_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "posts_rejected_by_fkey"
      columns: ["rejected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "posts_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"prediction_models": {
                  Row: {
                    "created_at": string,"evaluation": NonNullable<Json>,"id": string,"model_type": string,"parameters": NonNullable<Json>,"social_account_id": string,"status": string,"trained_at": string,"training_range": unknown,"training_sample_size": number,"updated_at": string,"version": number,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"evaluation": NonNullable<Json>,"id"?: string,"model_type": string,"parameters": NonNullable<Json>,"social_account_id": string,"status": string,"trained_at": string,"training_range"?: unknown,"training_sample_size": number,"updated_at"?: string,"version": number,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"evaluation"?: NonNullable<Json>,"id"?: string,"model_type"?: string,"parameters"?: NonNullable<Json>,"social_account_id"?: string,"status"?: string,"trained_at"?: string,"training_range"?: unknown,"training_sample_size"?: number,"updated_at"?: string,"version"?: number,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "prediction_models_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "prediction_models_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"prediction_results": {
                  Row: {
                    "actual": Json | null,"confidence_label": string,"created_at": string,"evaluated_at": string | null,"expected_comments": number | null,"expected_engagement_rate": number | null,"expected_impressions": number | null,"expected_likes": number | null,"features": NonNullable<Json>,"high_engagement_probability": number | null,"id": string,"intervals": NonNullable<Json>,"model_id": string,"post_id": string | null,"post_variant_id": string | null,"sample_size": number,"social_account_id": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actual"?: Json | null,"confidence_label": string,"created_at"?: string,"evaluated_at"?: string | null,"expected_comments"?: number | null,"expected_engagement_rate"?: number | null,"expected_impressions"?: number | null,"expected_likes"?: number | null,"features": NonNullable<Json>,"high_engagement_probability"?: number | null,"id"?: string,"intervals": NonNullable<Json>,"model_id": string,"post_id"?: string | null,"post_variant_id"?: string | null,"sample_size": number,"social_account_id": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "actual"?: Json | null,"confidence_label"?: string,"created_at"?: string,"evaluated_at"?: string | null,"expected_comments"?: number | null,"expected_engagement_rate"?: number | null,"expected_impressions"?: number | null,"expected_likes"?: number | null,"features"?: NonNullable<Json>,"high_engagement_probability"?: number | null,"id"?: string,"intervals"?: NonNullable<Json>,"model_id"?: string,"post_id"?: string | null,"post_variant_id"?: string | null,"sample_size"?: number,"social_account_id"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "prediction_results_model_id_fkey"
      columns: ["model_id"]
isOneToOne: false
      referencedRelation: "prediction_models"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prediction_results_post_fkey"
      columns: ["workspace_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "prediction_results_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "prediction_results_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "prediction_results_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "avatar_url": string | null,"created_at": string,"default_workspace_id": string | null,"full_name": string | null,"id": string,"locale": string,"notification_settings": NonNullable<Json>,"onboarding_completed_at": string | null,"theme": string,"timezone": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_url"?: string | null,"created_at"?: string,"default_workspace_id"?: string | null,"full_name"?: string | null,"id": string,"locale"?: string,"notification_settings"?: NonNullable<Json>,"onboarding_completed_at"?: string | null,"theme"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Update: {
                    "avatar_url"?: string | null,"created_at"?: string,"default_workspace_id"?: string | null,"full_name"?: string | null,"id"?: string,"locale"?: string,"notification_settings"?: NonNullable<Json>,"onboarding_completed_at"?: string | null,"theme"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profiles_default_workspace_id_fkey"
      columns: ["default_workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"publishing_attempts": {
                  Row: {
                    "attempt_number": number,"created_at": string,"duration_ms": number | null,"error_category": string | null,"error_code": string | null,"error_message": string | null,"external_post_id": string | null,"finished_at": string | null,"http_status": number | null,"id": string,"post_variant_id": string,"request_summary": Json | null,"response_summary": Json | null,"scheduled_post_id": string,"social_account_id": string,"started_at": string,"status": string,"trigger": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_number": number,"created_at"?: string,"duration_ms"?: number | null,"error_category"?: string | null,"error_code"?: string | null,"error_message"?: string | null,"external_post_id"?: string | null,"finished_at"?: string | null,"http_status"?: number | null,"id"?: string,"post_variant_id": string,"request_summary"?: Json | null,"response_summary"?: Json | null,"scheduled_post_id": string,"social_account_id": string,"started_at"?: string,"status"?: string,"trigger": string,"workspace_id": string
                  }
                  Update: {
                    "attempt_number"?: number,"created_at"?: string,"duration_ms"?: number | null,"error_category"?: string | null,"error_code"?: string | null,"error_message"?: string | null,"external_post_id"?: string | null,"finished_at"?: string | null,"http_status"?: number | null,"id"?: string,"post_variant_id"?: string,"request_summary"?: Json | null,"response_summary"?: Json | null,"scheduled_post_id"?: string,"social_account_id"?: string,"started_at"?: string,"status"?: string,"trigger"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "publishing_attempts_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "publishing_attempts_scheduled_post_fkey"
      columns: ["workspace_id","scheduled_post_id"]
isOneToOne: false
      referencedRelation: "scheduled_posts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "publishing_attempts_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "publishing_attempts_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"rate_limit_counters": {
                  Row: {
                    "count": number,"key": string,"window_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "count"?: number,"key": string,"window_start": string
                  }
                  Update: {
                    "count"?: number,"key"?: string,"window_start"?: string
                  }
                  Relationships: [
                    
                  ]
                },"scheduled_posts": {
                  Row: {
                    "attempt_count": number,"completed_at": string | null,"created_at": string,"created_by": string | null,"id": string,"idempotency_key": string,"last_error_category": string | null,"last_error_message": string | null,"lock_expires_at": string | null,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"next_attempt_at": string,"platform_state": Json | null,"post_id": string,"post_variant_id": string,"scheduled_at": string,"social_account_id": string,"status": string,"timezone": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"idempotency_key"?: string,"last_error_category"?: string | null,"last_error_message"?: string | null,"lock_expires_at"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"next_attempt_at": string,"platform_state"?: Json | null,"post_id": string,"post_variant_id": string,"scheduled_at": string,"social_account_id": string,"status"?: string,"timezone": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "attempt_count"?: number,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"idempotency_key"?: string,"last_error_category"?: string | null,"last_error_message"?: string | null,"lock_expires_at"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"next_attempt_at"?: string,"platform_state"?: Json | null,"post_id"?: string,"post_variant_id"?: string,"scheduled_at"?: string,"social_account_id"?: string,"status"?: string,"timezone"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "scheduled_posts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "scheduled_posts_post_fkey"
      columns: ["workspace_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "scheduled_posts_post_variant_fkey"
      columns: ["workspace_id","post_variant_id"]
isOneToOne: false
      referencedRelation: "post_variants"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "scheduled_posts_social_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "scheduled_posts_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"social_account_credentials": {
                  Row: {
                    "access_token_ciphertext": string,"access_token_expires_at": string | null,"created_at": string,"key_version": number,"last_refreshed_at": string | null,"refresh_failure_count": number,"refresh_locked_until": string | null,"refresh_token_ciphertext": string | null,"refresh_token_expires_at": string | null,"social_account_id": string,"token_type": string | null,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "access_token_ciphertext": string,"access_token_expires_at"?: string | null,"created_at"?: string,"key_version": number,"last_refreshed_at"?: string | null,"refresh_failure_count"?: number,"refresh_locked_until"?: string | null,"refresh_token_ciphertext"?: string | null,"refresh_token_expires_at"?: string | null,"social_account_id": string,"token_type"?: string | null,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "access_token_ciphertext"?: string,"access_token_expires_at"?: string | null,"created_at"?: string,"key_version"?: number,"last_refreshed_at"?: string | null,"refresh_failure_count"?: number,"refresh_locked_until"?: string | null,"refresh_token_ciphertext"?: string | null,"refresh_token_expires_at"?: string | null,"social_account_id"?: string,"token_type"?: string | null,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "social_account_credentials_account_fkey"
      columns: ["workspace_id","social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["workspace_id","id"]
    },{
      foreignKeyName: "social_account_credentials_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"social_accounts": {
                  Row: {
                    "account_type": string,"avatar_url": string | null,"capabilities": NonNullable<Json>,"connected_by": string | null,"created_at": string,"display_name": string,"engagement_sync_attempted_at": string | null,"engagement_synced_at": string | null,"external_account_id": string,"granted_scopes": (string)[],"id": string,"last_error": string | null,"last_synced_at": string | null,"metadata": NonNullable<Json>,"platform": string,"profile_url": string | null,"status": string,"token_expires_at": string | null,"updated_at": string,"username": string | null,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_type": string,"avatar_url"?: string | null,"capabilities"?: NonNullable<Json>,"connected_by"?: string | null,"created_at"?: string,"display_name": string,"engagement_sync_attempted_at"?: string | null,"engagement_synced_at"?: string | null,"external_account_id": string,"granted_scopes"?: (string)[],"id"?: string,"last_error"?: string | null,"last_synced_at"?: string | null,"metadata"?: NonNullable<Json>,"platform": string,"profile_url"?: string | null,"status"?: string,"token_expires_at"?: string | null,"updated_at"?: string,"username"?: string | null,"workspace_id": string
                  }
                  Update: {
                    "account_type"?: string,"avatar_url"?: string | null,"capabilities"?: NonNullable<Json>,"connected_by"?: string | null,"created_at"?: string,"display_name"?: string,"engagement_sync_attempted_at"?: string | null,"engagement_synced_at"?: string | null,"external_account_id"?: string,"granted_scopes"?: (string)[],"id"?: string,"last_error"?: string | null,"last_synced_at"?: string | null,"metadata"?: NonNullable<Json>,"platform"?: string,"profile_url"?: string | null,"status"?: string,"token_expires_at"?: string | null,"updated_at"?: string,"username"?: string | null,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "social_accounts_connected_by_fkey"
      columns: ["connected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "social_accounts_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"subscription_plans": {
                  Row: {
                    "billing_price_ids": Json | null,"code": string,"created_at": string,"currency": string,"description": string | null,"features": NonNullable<Json>,"id": string,"is_active": boolean,"limits": NonNullable<Json>,"name": string,"price_monthly_cents": number,"price_yearly_cents": number,"sort_order": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "billing_price_ids"?: Json | null,"code": string,"created_at"?: string,"currency"?: string,"description"?: string | null,"features"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"limits": NonNullable<Json>,"name": string,"price_monthly_cents"?: number,"price_yearly_cents"?: number,"sort_order"?: number,"updated_at"?: string
                  }
                  Update: {
                    "billing_price_ids"?: Json | null,"code"?: string,"created_at"?: string,"currency"?: string,"description"?: string | null,"features"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"limits"?: NonNullable<Json>,"name"?: string,"price_monthly_cents"?: number,"price_yearly_cents"?: number,"sort_order"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"usage_counters": {
                  Row: {
                    "created_at": string,"metric": string,"period_start": string,"updated_at": string,"value": number,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"metric": string,"period_start": string,"updated_at"?: string,"value"?: number,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"metric"?: string,"period_start"?: string,"updated_at"?: string,"value"?: number,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "usage_counters_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"webhook_events": {
                  Row: {
                    "attempts": number,"dedupe_key": string,"error_message": string | null,"id": string,"next_attempt_at": string | null,"payload": NonNullable<Json>,"platform": string,"processed_at": string | null,"received_at": string,"social_account_id": string | null,"status": string,"workspace_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"dedupe_key": string,"error_message"?: string | null,"id"?: string,"next_attempt_at"?: string | null,"payload": NonNullable<Json>,"platform": string,"processed_at"?: string | null,"received_at"?: string,"social_account_id"?: string | null,"status"?: string,"workspace_id"?: string | null
                  }
                  Update: {
                    "attempts"?: number,"dedupe_key"?: string,"error_message"?: string | null,"id"?: string,"next_attempt_at"?: string | null,"payload"?: NonNullable<Json>,"platform"?: string,"processed_at"?: string | null,"received_at"?: string,"social_account_id"?: string | null,"status"?: string,"workspace_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "webhook_events_social_account_id_fkey"
      columns: ["social_account_id"]
isOneToOne: false
      referencedRelation: "social_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "webhook_events_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_invitations": {
                  Row: {
                    "accepted_at": string | null,"created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"role": string,"status": string,"token_hash": string,"updated_at": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"created_at"?: string,"email": string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role": string,"status"?: string,"token_hash": string,"updated_at"?: string,"workspace_id": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"role"?: string,"status"?: string,"token_hash"?: string,"updated_at"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_invitations_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspace_invitations_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspace_members": {
                  Row: {
                    "created_at": string,"id": string,"invited_by": string | null,"joined_at": string,"role": string,"status": string,"updated_at": string,"user_id": string,"workspace_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"invited_by"?: string | null,"joined_at"?: string,"role": string,"status"?: string,"updated_at"?: string,"user_id": string,"workspace_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"invited_by"?: string | null,"joined_at"?: string,"role"?: string,"status"?: string,"updated_at"?: string,"user_id"?: string,"workspace_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspace_members_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspace_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspace_members_workspace_id_fkey"
      columns: ["workspace_id"]
isOneToOne: false
      referencedRelation: "workspaces"
      referencedColumns: ["id"]
    }
                  ]
                },"workspaces": {
                  Row: {
                    "approval_required": boolean,"billing_customer_id": string | null,"billing_subscription_id": string | null,"created_at": string,"current_period_end": string | null,"deleted_at": string | null,"id": string,"logo_path": string | null,"name": string,"owner_id": string,"plan_id": string,"settings": NonNullable<Json>,"slug": string,"subscription_status": string,"timezone": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approval_required"?: boolean,"billing_customer_id"?: string | null,"billing_subscription_id"?: string | null,"created_at"?: string,"current_period_end"?: string | null,"deleted_at"?: string | null,"id"?: string,"logo_path"?: string | null,"name": string,"owner_id": string,"plan_id": string,"settings"?: NonNullable<Json>,"slug": string,"subscription_status"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Update: {
                    "approval_required"?: boolean,"billing_customer_id"?: string | null,"billing_subscription_id"?: string | null,"created_at"?: string,"current_period_end"?: string | null,"deleted_at"?: string | null,"id"?: string,"logo_path"?: string | null,"name"?: string,"owner_id"?: string,"plan_id"?: string,"settings"?: NonNullable<Json>,"slug"?: string,"subscription_status"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workspaces_owner_id_fkey"
      columns: ["owner_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workspaces_plan_id_fkey"
      columns: ["plan_id"]
isOneToOne: false
      referencedRelation: "subscription_plans"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_invitation":
{ Args: { "p_token": string }; Returns: string
                           },
"analytics_timeseries":
{ Args: { "p_account_ids"?: (string)[],"p_from": string,"p_to": string,"p_workspace_id": string }; Returns: {
              "accounts_reporting": number,"avg_engagement_rate": number,"clicks": number,"comments_count": number,"followers": number,"impressions": number,"likes": number,"reach": number,"saves": number,"shares": number,"snapshot_date": string,"views": number
            }[]
                           },
"analytics_top_posts":
{ Args: { "p_account_ids"?: (string)[],"p_from": string,"p_limit"?: number,"p_to": string,"p_workspace_id": string }; Returns: Json
                           },
"approve_post":
{ Args: { "p_expected_updated_at"?: string,"p_post_id": string }; Returns: undefined
                           },
"cancel_scheduled_post":
{ Args: { "p_post_id": string }; Returns: undefined
                           },
"check_rate_limit":
{ Args: { "p_key": string,"p_max": number,"p_window_seconds": number }; Returns: boolean
                           },
"claim_automation_runs":
{ Args: { "p_batch_size": number,"p_worker_id": string }; Returns: {
              "available_at": string | null,
"created_at": string,
"dedupe_key": string,
"error_message": string | null,
"finished_at": string | null,
"id": string,
"locked_by": string | null,
"started_at": string | null,
"status": string,
"steps": NonNullable<Json>,
"trigger_event": NonNullable<Json>,
"updated_at": string,
"workflow_id": string,
"workspace_id": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "automation_runs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_due_publish_jobs":
{ Args: { "p_batch_size": number,"p_lock_seconds": number,"p_worker_id": string }; Returns: {
              "attempt_count": number,
"completed_at": string | null,
"created_at": string,
"created_by": string | null,
"id": string,
"idempotency_key": string,
"last_error_category": string | null,
"last_error_message": string | null,
"lock_expires_at": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"next_attempt_at": string,
"platform_state": Json | null,
"post_id": string,
"post_variant_id": string,
"scheduled_at": string,
"social_account_id": string,
"status": string,
"timezone": string,
"updated_at": string,
"workspace_id": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "scheduled_posts"
        isOneToOne: false
        isSetofReturn: true
      } },
"complete_publish_job":
{ Args: { "p_external_post_id": string,"p_external_post_url": string,"p_job_id": string }; Returns: undefined
                           },
"consume_ai_credits":
{ Args: { "p_amount": number,"p_limit"?: number,"p_workspace_id": string }; Returns: Json
                           },
"continue_publish_job":
{ Args: { "p_job_id": string,"p_next_attempt_at": string,"p_platform_state": Json }; Returns: undefined
                           },
"create_post_with_variants":
{ Args: { "p_payload": Json,"p_workspace_id": string }; Returns: string
                           },
"create_workspace":
{ Args: { "p_name": string,"p_slug": string,"p_timezone": string }; Returns: {
              "approval_required": boolean,
"billing_customer_id": string | null,
"billing_subscription_id": string | null,
"created_at": string,
"current_period_end": string | null,
"deleted_at": string | null,
"id": string,
"logo_path": string | null,
"name": string,
"owner_id": string,
"plan_id": string,
"settings": NonNullable<Json>,
"slug": string,
"subscription_status": string,
"timezone": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "workspaces"
        isOneToOne: true
        isSetofReturn: false
      } },
"dashboard_summary":
{ Args: { "p_workspace_id": string }; Returns: Json
                           },
"defer_automation_run":
{ Args: { "p_run_id": string,"p_until": string }; Returns: undefined
                           },
"delete_workspace":
{ Args: { "p_workspace_id": string }; Returns: undefined
                           },
"disable_workflow_auto_send":
{ Args: { "p_workflow_id": string }; Returns: undefined
                           },
"enable_workflow_auto_send":
{ Args: { "p_daily_cap": number,"p_workflow_id": string }; Returns: undefined
                           },
"ensure_conversation":
{ Args: { "p_external_conversation_id"?: string,"p_participant_avatar_url"?: string,"p_participant_external_id"?: string,"p_participant_name"?: string,"p_social_account_id": string,"p_workspace_id": string }; Returns: {
              "conversation_id": string,"created": boolean
            }[]
                           },
"fail_missed_publish_jobs":
{ Args: { "p_default_hours"?: number }; Returns: {
              "attempt_count": number,
"completed_at": string | null,
"created_at": string,
"created_by": string | null,
"id": string,
"idempotency_key": string,
"last_error_category": string | null,
"last_error_message": string | null,
"lock_expires_at": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"next_attempt_at": string,
"platform_state": Json | null,
"post_id": string,
"post_variant_id": string,
"scheduled_at": string,
"social_account_id": string,
"status": string,
"timezone": string,
"updated_at": string,
"workspace_id": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "scheduled_posts"
        isOneToOne: false
        isSetofReturn: true
      } },
"fail_publish_job":
{ Args: { "p_category": string,"p_job_id": string,"p_message": string,"p_retry_at": string }; Returns: string
                           },
"finish_automation_run":
{ Args: { "p_error_message"?: string,"p_run_id": string,"p_status": string,"p_steps"?: Json }; Returns: string
                           },
"finish_job_run":
{ Args: { "p_error_message"?: string,"p_run_id": string,"p_stats"?: Json,"p_status": string }; Returns: undefined
                           },
"get_job_health":
{ Args: { "p_workspace_id": string }; Returns: {
              "error_message": string,"finished_at": string,"job_name": string,"last_succeeded_at": string,"run_id": string,"started_at": string,"stats": Json,"status": string
            }[]
                           },
"get_workspace_members":
{ Args: { "p_workspace_id": string }; Returns: {
              "avatar_url": string,"email": string,"full_name": string,"joined_at": string,"member_id": string,"role": string,"status": string,"user_id": string
            }[]
                           },
"increment_usage":
{ Args: { "p_amount": number,"p_metric": string,"p_workspace_id": string }; Returns: number
                           },
"ingest_message":
{ Args: { "p_attachments"?: Json,"p_body"?: string,"p_conversation_id": string,"p_direction": string,"p_external_message_id": string,"p_message_type": string,"p_platform_created_at": string,"p_preview": string,"p_reply_window_expires_at"?: string,"p_sender_type"?: string,"p_sent_by"?: string,"p_workspace_id": string }; Returns: {
              "inserted": boolean,"message_id": string
            }[]
                           },
"mark_publish_job_needs_verification":
{ Args: { "p_job_id": string,"p_message": string }; Returns: undefined
                           },
"promote_prediction_model":
{ Args: { "p_model_id": string }; Returns: undefined
                           },
"reject_post":
{ Args: { "p_expected_updated_at"?: string,"p_post_id": string,"p_reason": string }; Returns: undefined
                           },
"release_publish_jobs":
{ Args: { "p_job_ids": (string)[],"p_worker_id": string }; Returns: number
                           },
"release_rate_limit":
{ Args: { "p_key": string,"p_window_seconds": number }; Returns: number
                           },
"remove_member":
{ Args: { "p_member_id": string }; Returns: undefined
                           },
"reschedule_post":
{ Args: { "p_post_id": string,"p_scheduled_at": string,"p_timezone": string }; Returns: undefined
                           },
"resolve_variant_verification":
{ Args: { "p_external_post_url"?: string,"p_resolution": string,"p_variant_id": string }; Returns: undefined
                           },
"retry_post_variant":
{ Args: { "p_variant_id": string }; Returns: string
                           },
"run_retention_cleanup":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"schedule_post":
{ Args: { "p_post_id": string,"p_scheduled_at": string,"p_timezone": string }; Returns: undefined
                           },
"set_member_role":
{ Args: { "p_member_id": string,"p_role": string }; Returns: undefined
                           },
"start_job_run":
{ Args: { "p_job_name": string,"p_run_id": string }; Returns: undefined
                           },
"update_post_with_variants":
{ Args: { "p_expected_updated_at"?: string,"p_payload": Json,"p_post_id": string }; Returns: string
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
