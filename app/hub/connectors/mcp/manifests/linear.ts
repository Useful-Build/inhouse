// Linear's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-31 from a live `tools/list` through a signed-in connection: Linear's docs
// (https://linear.app/docs/mcp, read again that day) name no tool. Each tool's description and input schema was read.
// Linear replaced its whole list between 2026-12-29 (76 tools, `list_issues`) and 2026-12-31 (136, `ListIssues`), so both
// are classed: a workspace may still get the older one, and a tool this list misses asks (connections/defaults.ts).
//
// - `read`: only a tool that changes nothing and sends nothing out. Two that sound like one ask, as a `write`: the older
//   `extract_images` fetches the images in any text it is given and, unlike `ExtractImages`, doesn't say it skips
//   addresses outside Linear; `whoami` isn't marked read-only by Linear and takes a `source` to report.
// - `send`: what can reach Slack, GitHub or another service. A comment goes on to the Slack, Jira or GitHub thread its own
//   is synced with, an issue can be tied to a Slack thread, a new project can open a public Slack channel, and an
//   automation can post to Slack and to synced issues. A project or initiative update, and an edit to one, goes on to the
//   Slack channel set for it (https://linear.app/docs/initiative-and-project-updates, read 2026-12-31). Feedback goes to
//   Linear itself. Sharing with people of the same workspace is a `write`.
// - `destructive`: each delete (to the trash too), a merge of labels (the source label is deleted) and a merged pull request.
import type { ToolSpend } from '../../../../shared/spend.ts'
import { classes, type McpManifest } from './types'

const credits = (spend: Omit<ToolSpend, 'makes'>, ...names: string[]): Record<string, ToolSpend> => Object.fromEntries(names.map(n => [n, { makes: 'other', ...spend }]))

export const LINEAR_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.linear.app/mcp',
  settings: {},
  // Link hosts (https://linear.app/developers/graphql, read 2026-12-17): an issue's address is `https://linear.app/<workspace>/issue/...`.
  linkHosts: ['linear.app'],
  tools: classes({
    read: [
      // The list of 2026-12-31.
      'ListIssueLabels', 'ListProjectLabels', 'ListInitiativeLabels', 'ListEligibleTeamsForSkillSharing', 'ListUserSkills',
      'ListTeams', 'ListTeamMembers', 'SuggestIssueProperties', 'QueryIssueActivity', 'ListIssueTemplates', 'ListUsers',
      'GetCurrentUser', 'SearchEntities', 'RetrieveEntities', 'DescribeEntityTypes', 'CheckTriageResponsibility',
      'SearchDocumentation', 'ViewImage', 'ExtractImages', 'ListCycles', 'ListDocumentTemplates', 'ListProjectTemplates',
      'ListInboxNotifications', 'SuggestProjectProperties', 'QueryProjectActivity', 'ListProjects', 'AggregateProjects',
      'ListProjectViews', 'ListProjectUpdates', 'GetProjectUpdateDraft', 'ListReviewCriteria', 'GetRiskAssessment',
      'ListAutomations', 'ListAutomationRepositories', 'ListDocuments', 'SuggestDocumentProperties', 'ListTeamResources',
      'ListWorkspaceResources', 'ListIssues', 'ListIssueViews', 'SuggestIconProperties', 'ReadFile', 'ReadSkillGuide',
      // The list of 2026-12-29.
      'get_attachment', 'list_agent_skills', 'get_agent_skill', 'list_comments', 'list_cycles', 'list_custom_views',
      'get_document', 'list_documents', 'list_home_resources', 'get_issue', 'list_issues', 'list_issue_statuses',
      'get_issue_status', 'list_issue_labels', 'list_projects', 'get_project', 'list_project_labels',
      'list_release_pipelines', 'list_releases', 'get_release', 'list_release_notes', 'get_release_note', 'list_milestones',
      'get_milestone', 'get_notifications', 'list_teams', 'get_team', 'get_triage_responsibility', 'list_templates',
      'get_template', 'list_users', 'get_user', 'get_workspace', 'search_documentation', 'get_diff', 'list_diffs',
      'get_diff_threads', 'get_status_updates',
    ],
    write: [
      'CreateIssueLabel', 'UpdateIssueLabel', 'RetireIssueLabel', 'RestoreIssueLabel', 'CreateProjectLabel',
      'UpdateProjectLabel', 'RetireProjectLabel', 'RestoreProjectLabel', 'CreateInitiativeLabel', 'UpdateInitiativeLabel',
      'RetireInitiativeLabel', 'RestoreInitiativeLabel', 'CreateUserSkill', 'UpdateUserSkill', 'CreateTeam', 'UpdateTeam',
      'AddTeamMember', 'BulkAddTeamMember', 'UpdateTeamMemberRole', 'RemoveTeamMember', 'BulkUpdateIssue',
      'UpdateAttachment', 'RestoreIssue', 'CreateAttachmentFromUpload', 'CreateIssueTemplate', 'UpdateIssueTemplate',
      'UpdateCycle', 'UpdatePullRequestReviewFinding', 'CreateDocumentTemplate', 'UpdateDocumentTemplate',
      'CreateProjectTemplate', 'UpdateProjectTemplate', 'UpdateInboxNotification', 'SetReminder', 'UpdateProject',
      'RestoreProject', 'CreateProjectMilestone', 'UpdateProjectMilestone', 'CreateProjectView', 'UpdateProjectView',
      'UpsertProjectUpdateDraft', 'SaveReviewCriterion',
      'UpdateRiskAssessment', 'ResolveComment', 'CreateDocument', 'UpdateDocument', 'RestoreDocument', 'ShareDocument',
      'PinDocument', 'CreateTeamResource', 'UpdateTeamResource', 'CreateWorkspaceResource', 'UpdateWorkspaceResource',
      'CreateIssueView', 'UpdateIssueView', 'PrepareFileUpload', 'CreateFile',
      'extract_images', 'whoami', 'prepare_attachment_upload', 'prepare_file_upload', 'create_attachment_from_upload',
      'create_attachment', 'save_document', 'share_document', 'unshare_document', 'save_home_section', 'save_home_pin',
      'save_issue', 'save_issue_label', 'create_issue_label', 'retire_issue_label', 'restore_issue_label', 'save_project',
      'retire_project_label', 'restore_project_label', 'save_project_label', 'save_release', 'save_release_note',
      'share_issue', 'unshare_issue', 'save_milestone', 'mark_notification', 'resolve_diff_thread',
    ],
    send: [
      'CreateIssue', 'UpdateIssue', 'PostComment', 'EditComment', 'CreateProject', 'CreateProjectSlackChannel',
      'CreateProjectUpdate', 'UpdateProjectUpdate',
      'CreateAutomation', 'UpdateAutomation', 'EditAutomation', 'RunAutomation', 'RerunPullRequestReview', 'SubmitToolFeedback',
      'save_comment', 'save_diff_comment', 'submit_diff_review', 'update_diff', 'save_status_update',
    ],
    destructive: [
      'DeleteIssueLabel', 'MergeIssueLabels', 'DeleteProjectLabel', 'MergeProjectLabels', 'DeleteInitiativeLabel',
      'MergeInitiativeLabels', 'DeleteUserSkill', 'DeleteAttachment', 'DeleteIssue', 'DeleteDocumentTemplate',
      'DeleteProject', 'DeleteProjectMilestone', 'DeleteProjectView', 'DeleteProjectUpdateDraft', 'DeleteProjectUpdate',
      'DeleteReviewCriterion', 'DeleteAutomation', 'DeleteComment', 'DeleteDocument', 'DeleteTeamResource',
      'DeleteWorkspaceResource', 'DeleteIssueView',
      'delete_attachment', 'delete_comment', 'delete_home_resource', 'delete_diff_comment', 'merge_diff', 'delete_status_update',
    ],
  }),
  // Linear bills AI credits for each automation run and each review of a pull request
  // (https://linear.app/docs/ai-credits, read 2026-12-31). Making, changing or turning on an automation asks too: one yes
  // covers every run it then starts by itself, and its card says it may spend, as the call itself runs nothing.
  spends: {
    ...credits({ maybe: true }, 'CreateAutomation', 'UpdateAutomation', 'EditAutomation'),
    ...credits({}, 'RunAutomation', 'RerunPullRequestReview'),
  },
  // One call changes many: up to 100 issues, 50 memberships, 100 resources of a team's home or 20 pinned documents; a label
  // merge moves every item that has the label. Every other delete names one thing, so it is `destructive` alone, as on the other servers.
  bulk: ['BulkUpdateIssue', 'BulkAddTeamMember', 'DeleteTeamResource', 'PinDocument', 'MergeIssueLabels', 'MergeProjectLabels', 'MergeInitiativeLabels'],
  // One of its resources can be a folder, which takes what it holds with it: a count of the list would say too few.
  uncounted: ['DeleteTeamResource'],
}
