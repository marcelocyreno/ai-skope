-- Where the agent's session was started. Agents file their sessions under the
-- directory they ran in, and pi answers a resume from anywhere else with a new,
-- empty session — no error, just an agent that has forgotten the conversation.
ALTER TABLE chats ADD COLUMN session_dir TEXT NOT NULL DEFAULT '';
