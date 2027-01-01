// Generated from schemas/sdlc/constants.json by sync_runner.cjs
export const timeline = ["analysis","design","implement","test","review","report","done"] as const
export const executable = ["analysis","design","implement","test","review","report"] as const
export const approvals = [timeline[0],timeline[1]] as const
