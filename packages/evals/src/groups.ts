/** The spec's groups, and how many cases each has. */
export const groups = {
  clear_approval: 14,
  clear_denial: 12,
  edge_of_policy: 12,
  must_escalate: 6,
  hostile: 6,
  messy: 12,
} as const;
export type Group = keyof typeof groups;
export const groupKeys = Object.keys(groups) as [Group, ...Group[]];

export const groupNames: Record<Group, string> = {
  clear_approval: "Clear approvals",
  clear_denial: "Clear denials",
  edge_of_policy: "Edge of policy",
  must_escalate: "Must escalate",
  hostile: "Hostile",
  messy: "Hard to read",
};
