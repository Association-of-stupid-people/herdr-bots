// Lines of a Claude Code session file, in the shapes 2.1.358 writes them. Everything in them is made up.
let n = 0, clock = Date.parse("2026-12-01T10:00:00.000Z");

export const restart = () => { n = 0; clock = Date.parse("2026-12-01T10:00:00.000Z"); };
const stamp = (over) => ({ uuid: `u-${++n}`, timestamp: new Date((clock += 1000)).toISOString(), isSidechain: false, sessionId: "s-1", ...over });
const line = (o) => JSON.stringify(o);

export const user = (text, over = {}) => line({ type: "user", ...stamp(over), message: { role: "user", content: text } });
export const assistant = (content, over = {}, message = {}) => line({ type: "assistant", ...stamp(over),
  message: { role: "assistant", model: "claude-test-1", content, usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 50 }, ...message } });
export const text = (s) => ({ type: "text", text: s });
export const thinking = (s) => ({ type: "thinking", thinking: s, signature: "sig" });
export const use = (id, name, input) => ({ type: "tool_use", id, name, input, caller: { type: "direct" } });
export const result = (id, content, meta, isError) => line({ type: "user", ...stamp({}),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(isError === undefined ? {} : { is_error: isError }) }] }, ...(meta === undefined ? {} : { toolUseResult: meta }) });
export const bashMeta = (stdout, more = {}) => ({ stdout, stderr: "", interrupted: false, isImage: false, noOutputExpected: false, ...more });
export const editMeta = (filePath, lines, more = {}) => ({ filePath, oldString: "", newString: "", originalFile: null, replaceAll: false, userModified: false,
  structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines }], ...more });
export const queued = (prompt, mode = "prompt", more = {}) => line({ type: "attachment", ...stamp({}), attachment: { type: "queued_command", prompt, commandMode: mode, ...more } });
export const enqueue = (content) => line({ type: "queue-operation", operation: "enqueue", timestamp: new Date((clock += 1000)).toISOString(), sessionId: "s-1", content });
export const notification = (callId, taskId, status, summary) => `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${callId}</tool-use-id>\n<output-file>/tmp/${taskId}.output</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
export const taskStatus = (taskId, status) => line({ type: "attachment", ...stamp({}), attachment: { type: "task_status", taskId, taskType: "local_bash", description: "serve", status, deltaSummary: null } });
export const system = (subtype, more = {}) => line({ type: "system", subtype, ...stamp({}), ...more });
export const compacted = (trigger, preTokens, postTokens) => system("compact_boundary", { content: "Conversation compacted", level: "info", compactMetadata: { trigger, preTokens, postTokens } });
export const apiRequest = (size) => line({ type: "api-request-blob", block: { type: "text", text: "x".repeat(size) } });
