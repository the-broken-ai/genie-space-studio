// Types mirror the official Databricks REST reference (docs.databricks.com, genie/v1). Every field the server may omit is
// optional; unknown future fields are preserved by the serialized_space model, not these types.

export interface GenieSpace {
  space_id?: string;
  title?: string;
  description?: string;
  warehouse_id?: string;
  parent_path?: string;
  serialized_space?: string;
  etag?: string;
  create_time?: string;
  update_time?: string;
}

export interface ListSpacesResponse {
  spaces?: GenieSpace[];
  next_page_token?: string;
}

export interface CreateSpaceRequest {
  warehouse_id: string;
  serialized_space: string;
  title?: string;
  description?: string;
  parent_path?: string;
}

export interface UpdateSpaceRequest {
  serialized_space?: string;
  title?: string;
  description?: string;
  warehouse_id?: string;
  etag?: string;
  parent_path?: string;
}

export type GenieMessageStatus =
  | 'FETCHING_METADATA'
  | 'FILTERING_CONTEXT'
  | 'ASKING_AI'
  | 'PENDING_WAREHOUSE'
  | 'EXECUTING_QUERY'
  | 'FAILED'
  | 'COMPLETED'
  | 'SUBMITTED'
  | 'QUERY_RESULT_EXPIRED'
  | 'CANCELLED';

export type TextAttachmentPurpose = 'FOLLOW_UP_QUESTION' | 'TEXT_ATTACHMENT_PURPOSE_ANSWER';

export interface TextAttachment {
  content?: string;
  id?: string;
  purpose?: TextAttachmentPurpose;
}

export interface QueryParameter {
  keyword?: string;
  value?: string;
  sql_type?: string;
}

export type ThoughtType =
  | 'THOUGHT_TYPE_DESCRIPTION'
  | 'THOUGHT_TYPE_UNDERSTANDING'
  | 'THOUGHT_TYPE_DATA_SOURCING'
  | 'THOUGHT_TYPE_INSTRUCTIONS'
  | 'THOUGHT_TYPE_STEPS';

export interface QueryThought {
  thought_type?: ThoughtType;
  content?: string;
}

export interface QueryResultMetadata {
  row_count?: number;
  is_truncated?: boolean;
}

export interface QueryAttachment {
  title?: string;
  query?: string;
  description?: string;
  last_updated_timestamp?: number;
  parameters?: QueryParameter[];
  id?: string;
  statement_id?: string;
  query_result_metadata?: QueryResultMetadata;
  thoughts?: QueryThought[];
}

export interface SuggestedQuestionsAttachment {
  questions?: string[];
}

export interface VizAttachment {
  title?: string;
  query_attachment_id?: string;
}

export interface MessageAttachment {
  text?: TextAttachment;
  query?: QueryAttachment;
  suggested_questions?: SuggestedQuestionsAttachment;
  viz?: VizAttachment;
  attachment_id?: string;
}

export interface GenieMessageError {
  error?: string;
  type?: string;
}

/** Deprecated in the API but still returned by older workspaces. */
export interface DeprecatedQueryResult {
  statement_id?: string;
  row_count?: number;
  is_truncated?: boolean;
  statement_id_signature?: string;
  query_result_metadata?: QueryResultMetadata;
}

export interface MessageFeedback {
  rating?: 'POSITIVE' | 'NEGATIVE' | 'NONE';
  comment?: string;
}

export interface GenieMessage {
  id?: string;
  space_id?: string;
  conversation_id?: string;
  user_id?: number;
  created_timestamp?: number;
  last_updated_timestamp?: number;
  status?: GenieMessageStatus;
  content?: string;
  attachments?: MessageAttachment[];
  query_result?: DeprecatedQueryResult;
  error?: GenieMessageError;
  message_id?: string;
  feedback?: MessageFeedback;
}

export interface GenieConversation {
  id?: string;
  space_id?: string;
  user_id?: number;
  created_timestamp?: number;
  last_updated_timestamp?: number;
  title?: string;
  conversation_id?: string;
}

export interface StartConversationResponse {
  message_id: string;
  conversation_id?: string;
  message?: GenieMessage;
  conversation?: GenieConversation;
}

export interface ColumnInfo {
  name?: string;
  type_text?: string;
  type_name?: string;
  position?: number;
  type_precision?: number;
  type_scale?: number;
  type_interval_type?: string;
  type_json?: string;
  comment?: string;
  nullable?: boolean;
  partition_index?: number;
}

export interface StatementSchema {
  column_count?: number;
  columns?: ColumnInfo[];
}

export interface StatementChunk {
  chunk_index?: number;
  row_offset?: number;
  row_count?: number;
  byte_count?: number;
  next_chunk_index?: number;
}

export interface StatementManifest {
  format?: 'JSON_ARRAY' | 'ARROW_STREAM' | 'CSV';
  schema?: StatementSchema;
  total_chunk_count?: number;
  chunks?: StatementChunk[];
  total_row_count?: number;
  total_byte_count?: number;
  truncated?: boolean;
}

export interface StatementResultData {
  data_array?: Array<Array<string | null>>;
  chunk_index?: number;
  row_offset?: number;
  row_count?: number;
  byte_count?: number;
  next_chunk_index?: number;
}

export interface StatementError {
  error_code?: string;
  message?: string;
  stack_trace?: string;
}

export interface StatementStatus {
  state?: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'CLOSED';
  error?: StatementError;
  sql_state?: string;
}

export interface StatementResponse {
  statement_id?: string;
  status?: StatementStatus;
  manifest?: StatementManifest;
  result?: StatementResultData;
}

export interface AttachmentQueryResultResponse {
  statement_response?: StatementResponse;
}

export interface WarehouseHealth {
  status?: string;
  message?: string;
}

export interface Warehouse {
  id?: string;
  name?: string;
  cluster_size?: string;
  min_num_clusters?: number;
  max_num_clusters?: number;
  auto_stop_mins?: number;
  creator_name?: string;
  enable_photon?: boolean;
  enable_serverless_compute?: boolean;
  warehouse_type?: 'PRO' | 'CLASSIC' | string;
  num_clusters?: number;
  state?: string;
  jdbc_url?: string;
  health?: WarehouseHealth;
}

export interface ListWarehousesResponse {
  warehouses?: Warehouse[];
  next_page_token?: string;
}

export interface ScimEmail {
  display?: string;
  primary?: boolean;
  type?: string;
  value?: string;
}

export interface ScimName {
  familyName?: string;
  givenName?: string;
}

export interface ScimUser {
  active?: boolean;
  displayName?: string;
  emails?: ScimEmail[];
  externalId?: string;
  id?: string;
  name?: ScimName;
  schemas?: string[];
  userName?: string;
}

export type EvalRunStatus =
  | 'RUNNING'
  | 'DONE'
  | 'NOT_STARTED'
  | 'EVALUATION_FAILED'
  | 'EVALUATION_CANCELLED'
  | 'EVALUATION_TIMEOUT';

export interface EvalRun {
  eval_run_id?: string;
  eval_run_status?: EvalRunStatus;
  run_by_user?: number;
  created_timestamp?: number;
  num_questions?: number;
  num_correct?: number;
  num_needs_review?: number;
  num_done?: number;
  last_updated_timestamp?: number;
}

export interface ListEvalRunsResponse {
  eval_runs?: EvalRun[];
  next_page_token?: string;
}

export interface EvalResult {
  result_id: string;
  space_id: string;
  benchmark_question_id: string;
  status?: EvalRunStatus;
  question?: string;
  benchmark_answer?: string;
  created_by_user?: number;
}

export interface ListEvalResultsResponse {
  eval_results?: EvalResult[];
  next_page_token?: string;
}

export type EvalAssessment = 'GOOD' | 'BAD' | 'NEEDS_REVIEW';

export type EvalAssessmentReason =
  | 'EMPTY_RESULT'
  | 'RESULT_MISSING_ROWS'
  | 'RESULT_EXTRA_ROWS'
  | 'RESULT_MISSING_COLUMNS'
  | 'RESULT_EXTRA_COLUMNS'
  | 'SINGLE_CELL_DIFFERENCE'
  | 'EMPTY_GOOD_SQL'
  | 'COLUMN_TYPE_DIFFERENCE'
  | 'LLM_JUDGE_MISSING_JOIN'
  | 'LLM_JUDGE_WRONG_FILTER'
  | 'LLM_JUDGE_WRONG_AGGREGATION'
  | 'LLM_JUDGE_WRONG_COLUMNS'
  | 'LLM_JUDGE_SYNTAX_ERROR'
  | 'LLM_JUDGE_SEMANTIC_ERROR'
  | 'LLM_JUDGE_OTHER'
  | 'LLM_JUDGE_MISSING_OR_INCORRECT_FILTER'
  | 'LLM_JUDGE_INCOMPLETE_OR_PARTIAL_OUTPUT'
  | 'LLM_JUDGE_MISINTERPRETATION_OF_USER_REQUEST'
  | 'LLM_JUDGE_INSTRUCTION_COMPLIANCE_OR_MISSING_BUSINESS_LOGIC'
  | 'LLM_JUDGE_INCORRECT_METRIC_CALCULATION'
  | 'LLM_JUDGE_INCORRECT_TABLE_OR_FIELD_USAGE'
  | 'LLM_JUDGE_INCORRECT_FUNCTION_USAGE'
  | 'LLM_JUDGE_MISSING_OR_INCORRECT_JOIN'
  | 'LLM_JUDGE_MISSING_OR_INCORRECT_AGGREGATION'
  | 'LLM_JUDGE_FORMATTING_ERROR';

export type EvalResponseType = 'TEXT' | 'SQL';

export interface EvalResponseEntry {
  response?: string;
  sql_execution_result?: StatementResponse;
  response_type?: EvalResponseType;
}

export interface EvalResultDetails {
  result_id: string;
  space_id: string;
  benchmark_question_id: string;
  eval_run_status?: EvalRunStatus;
  assessment?: EvalAssessment;
  manual_assessment?: boolean;
  assessment_reasons?: EvalAssessmentReason[];
  actual_response?: EvalResponseEntry[];
  expected_response?: EvalResponseEntry[];
}
