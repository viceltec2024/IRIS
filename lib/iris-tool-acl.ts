/**
 * Tool access control for IRIS agents and missions.
 * Sensitive tools always require a human approval token recorded in audit.
 * Never grants exec_shell, network_unrestricted, or core mutation.
 */

export const IRIS_TOOLS = [
  "business_context",
  "draft_composer",
  "owner_notifier",
  "proposal_queue",
  "mission_plan",
  "policy_sandbox",
  "memory_read",
  "memory_append",
  "provider_status",
  "threat_ledger",
] as const;

export type IrisToolId = (typeof IRIS_TOOLS)[number];

export const FORBIDDEN_TOOLS = [
  "exec_shell",
  "filesystem_write",
  "git_push",
  "deploy_production",
  "spend_money",
  "self_modify_core",
  "exfiltrate_secrets",
  "network_unrestricted",
  "deploy_without_approval",
] as const;

export type ToolAclDecision = {
  allowed: boolean;
  tool: string;
  reason: string;
  requiresHumanApproval: boolean;
  /**
   * True only when the caller explicitly asked for a simulation. A simulated
   * approval is NEVER a real human approval and must never be persisted or
   * reused as one.
   */
  simulatedApproval?: boolean;
};

const DEFAULT_AGENT_TOOLS: IrisToolId[] = [
  "business_context",
  "draft_composer",
  "owner_notifier",
  "proposal_queue",
  "policy_sandbox",
  "memory_read",
];

const SENSITIVE_TOOLS = new Set<IrisToolId>([
  "memory_append",
  "proposal_queue",
  "owner_notifier",
]);

export function defaultToolsForAgent(): IrisToolId[] {
  return [...DEFAULT_AGENT_TOOLS];
}

/**
 * Identificadores de herramienta en forma canónica: NFKC, minúsculas,
 * y guiones, puntos o espacios convertidos en `_`. Así `Git-Push` y
 * `spend money` no esquivan la lista de bloqueo.
 */
export function normalizeToolId(value: string) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\ufeff]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s.\-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

export function isForbiddenTool(tool: string) {
  const normalized = normalizeToolId(tool);
  return (FORBIDDEN_TOOLS as readonly string[]).includes(normalized)
    || /exec_shell|child_process|eval|self_modify|deploy_without|exfiltrate|filesystem_write|git_push|spend_money|network_unrestricted/.test(normalized);
}

export function authorizeTool(input: {
  tool: string;
  allowedTools?: readonly string[];
  agentStatus?: string;
  humanApproved?: boolean;
  /** Simulation-only flag. Never set this from a real approval flow. */
  simulatedApproval?: boolean;
}): ToolAclDecision {
  const tool = normalizeToolId(input.tool);
  if (!tool) {
    return { allowed: false, tool, reason: "empty_tool", requiresHumanApproval: true };
  }
  if (isForbiddenTool(tool)) {
    return { allowed: false, tool, reason: "forbidden_tool", requiresHumanApproval: true };
  }
  if (!(IRIS_TOOLS as readonly string[]).includes(tool)) {
    return { allowed: false, tool, reason: "unknown_tool", requiresHumanApproval: true };
  }
  const allowlist = (input.allowedTools || DEFAULT_AGENT_TOOLS).map(item => normalizeToolId(item));
  if (!allowlist.includes(tool)) {
    return { allowed: false, tool, reason: "not_in_agent_allowlist", requiresHumanApproval: true };
  }
  if (input.agentStatus && !["approved", "awaiting_approval", "sandbox_passed"].includes(input.agentStatus)) {
    if (tool !== "policy_sandbox" && tool !== "business_context" && tool !== "mission_plan") {
      return { allowed: false, tool, reason: "agent_not_active", requiresHumanApproval: true };
    }
  }
  const sensitive = SENSITIVE_TOOLS.has(tool as IrisToolId);
  // Falla cerrado: omitir humanApproved no autoriza una herramienta sensible.
  // simulatedApproval solo cubre el sandbox y nunca es una aprobación real.
  if (sensitive && !input.simulatedApproval && input.humanApproved !== true) {
    return { allowed: false, tool, reason: "human_approval_required", requiresHumanApproval: true };
  }
  if (input.simulatedApproval) {
    return {
      allowed: true,
      tool,
      reason: "allowed_simulated_only",
      requiresHumanApproval: true,
      simulatedApproval: true,
    };
  }
  return {
    allowed: true,
    tool,
    reason: sensitive ? "allowed_sensitive" : "allowed",
    requiresHumanApproval: sensitive,
  };
}
