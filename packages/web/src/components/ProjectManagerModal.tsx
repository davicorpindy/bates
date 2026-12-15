import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnCounts } from '@bureauhaus/core';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  Check,
  Database,
  FileText,
  Folder,
  FolderGit2,
  FolderPlus,
  Pencil,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiRequestError,
  type DiscoveredWorkspaceCandidate,
  type ProjectDetailsResponse,
  type ProjectSummary,
  type SyncProjectInstructionsResponse,
  type WorkspaceDiscoveryResponse,
  fetchDiscoveredProjects,
  fetchProjectDetails,
  registerProjectOnServer,
  removeProjectOnServer,
  renameProjectOnServer,
  syncProjectInstructionsOnServer,
} from '../api/client.js';
import type { AuthRecoveryController } from '../hooks/useAuthRecovery.js';

export const PROJECT_DETAIL_COLUMNS: ReadonlyArray<{
  key: keyof Pick<
    ColumnCounts,
    'backlog' | 'ready' | 'in_progress' | 'review' | 'blocked' | 'done'
  >;
  label: string;
  accent: string;
}> = [
  { key: 'backlog', label: 'Backlog', accent: '#7c8596' },
  { key: 'ready', label: 'Ready', accent: '#6fa8dc' },
  { key: 'in_progress', label: 'In Progress', accent: '#2bb3a3' },
  { key: 'review', label: 'Review', accent: '#e0a63e' },
  { key: 'blocked', label: 'Blocked', accent: '#e07a63' },
  { key: 'done', label: 'Done', accent: '#a394e8' },
];

export interface ProjectManagerModalProps {
  projects: ReadonlyArray<ProjectSummary>;
  activeProjectId: string | null;
  apiBaseUrl: string;
  authToken: string;
  executeWithAuthRecovery: AuthRecoveryController['executeWithAuthRecovery'];
  onClose: () => void;
  onSwitchProject: (projectId: string) => Promise<void> | void;
  onProjectsChanged: (preferredActiveId?: string | null) => Promise<unknown> | void;
  onToast?: ((kind: 'error' | 'info', text: string) => void) | undefined;
  initialSelectedProjectId?: string | null | undefined;
  initialDetails?: ProjectDetailsResponse | null | undefined;
  initialDiscovery?: WorkspaceDiscoveryResponse | null | undefined;
  initialShowAddForm?: boolean | undefined;
}

/**
 * Formats a byte size into a compact human-readable label.
 */
export function formatProjectByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Not initialized';
  }
  if (bytes < 1024) {
    return `${String(Math.round(bytes))} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resolveInitialInspectedId(
  projects: ReadonlyArray<ProjectSummary>,
  activeProjectId: string | null,
  preferredId?: string | null,
): string | null {
  if (preferredId && projects.some((p) => p.id === preferredId)) {
    return preferredId;
  }
  if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
    return activeProjectId;
  }
  return projects[0]?.id ?? null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

export function ProjectManagerModal({
  projects,
  activeProjectId,
  apiBaseUrl,
  authToken,
  executeWithAuthRecovery,
  onClose,
  onSwitchProject,
  onProjectsChanged,
  onToast,
  initialSelectedProjectId,
  initialDetails = null,
  initialDiscovery = null,
  initialShowAddForm = false,
}: ProjectManagerModalProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() =>
    resolveInitialInspectedId(projects, activeProjectId, initialSelectedProjectId),
  );
  const [details, setDetails] = useState<ProjectDetailsResponse | null>(initialDetails);
  const [loadingDetails, setLoadingDetails] = useState<boolean>(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<WorkspaceDiscoveryResponse | null>(
    initialDiscovery,
  );
  const [registeringCandidatePath, setRegisteringCandidatePath] = useState<string | null>(
    null,
  );

  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>('');
  const [renamingBusy, setRenamingBusy] = useState<boolean>(false);

  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingBusy, setRemovingBusy] = useState<boolean>(false);

  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const [syncingInstructions, setSyncingInstructions] = useState<boolean>(false);
  const [syncResult, setSyncResult] = useState<SyncProjectInstructionsResponse | null>(
    null,
  );

  const [showAddForm, setShowAddForm] = useState<boolean>(initialShowAddForm);
  const [addRepoPath, setAddRepoPath] = useState<string>('');
  const [addDisplayName, setAddDisplayName] = useState<string>('');
  const [addingProject, setAddingProject] = useState<boolean>(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedProjectId((prev) =>
      resolveInitialInspectedId(projects, activeProjectId, prev),
    );
  }, [projects, activeProjectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const inspectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const loadDetails = useCallback(
    async (projectId: string) => {
      setLoadingDetails(true);
      setDetailsError(null);
      try {
        const fetched = await fetchProjectDetails(apiBaseUrl, projectId, authToken);
        setDetails(fetched);
      } catch (err) {
        setDetails(null);
        setDetailsError(getErrorMessage(err, 'Failed to load project details'));
      } finally {
        setLoadingDetails(false);
      }
    },
    [apiBaseUrl, authToken],
  );

  const loadDiscovery = useCallback(async () => {
    try {
      const fetched = await fetchDiscoveredProjects(apiBaseUrl, authToken);
      setDiscovery(fetched);
    } catch {
      // Discovery is best-effort; keep modal functional if unavailable
    }
  }, [apiBaseUrl, authToken]);

  useEffect(() => {
    if (initialDiscovery !== null && discovery === initialDiscovery) {
      return;
    }
    void loadDiscovery();
    // Refresh discovery when project list changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadDiscovery, projects.length]);

  useEffect(() => {
    if (!selectedProjectId) {
      setDetails(null);
      return;
    }
    if (initialDetails && initialDetails.project.id === selectedProjectId && details === initialDetails) {
      return;
    }
    setSyncResult(null);
    void loadDetails(selectedProjectId);
    // Re-fetch when inspected project changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId, loadDetails]);

  const handleSelectProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    setActionError(null);
    setConfirmRemoveId(null);
  };

  const handleSwitch = async (projectId: string) => {
    if (switchingId !== null) {
      return;
    }
    setSwitchingId(projectId);
    setActionError(null);
    try {
      await onSwitchProject(projectId);
      setSelectedProjectId(projectId);
      await loadDetails(projectId);
    } catch (err) {
      setActionError(getErrorMessage(err, 'Failed to switch project'));
    } finally {
      setSwitchingId(null);
    }
  };

  const beginRename = (project: ProjectSummary) => {
    setRenamingProjectId(project.id);
    setRenameDraft(project.name);
    setConfirmRemoveId(null);
    setActionError(null);
  };

  const cancelRename = () => {
    setRenamingProjectId(null);
    setRenameDraft('');
  };

  const handleSaveRename = async (projectId: string) => {
    const trimmed = renameDraft.trim();
    if (trimmed.length === 0 || renamingBusy) {
      if (trimmed.length === 0) {
        setActionError('Project name cannot be blank.');
      }
      return;
    }
    setRenamingBusy(true);
    setActionError(null);
    try {
      const updated = await executeWithAuthRecovery(
        (token) => renameProjectOnServer(apiBaseUrl, projectId, trimmed, token),
        {
          authPromptNotice: 'Enter your Bureauhaus Bearer token to rename a project.',
        },
      );
      setRenamingProjectId(null);
      setRenameDraft('');
      await onProjectsChanged(updated.registry.active_project_id);
      if (selectedProjectId === projectId) {
        await loadDetails(projectId);
      }
      onToast?.('info', `Renamed project to ${updated.project.name}`);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        const msg = getErrorMessage(err, 'Failed to rename project');
        setActionError(msg);
        onToast?.('error', msg);
      }
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleConfirmRemove = async (project: ProjectSummary) => {
    if (projects.length <= 1 || removingBusy) {
      return;
    }
    setRemovingBusy(true);
    setActionError(null);
    try {
      const removed = await executeWithAuthRecovery(
        (token) => removeProjectOnServer(apiBaseUrl, project.id, token),
        {
          authPromptNotice: 'Enter your Bureauhaus Bearer token to remove a project.',
        },
      );
      setConfirmRemoveId(null);
      const fallbackId =
        removed.registry.active_project_id ??
        removed.registry.projects[0]?.id ??
        null;
      if (selectedProjectId === project.id) {
        setSelectedProjectId(fallbackId);
      }
      await onProjectsChanged(removed.registry.active_project_id);
      onToast?.('info', `Removed project ${project.name} from registry`);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        const msg = getErrorMessage(err, 'Failed to remove project');
        setActionError(msg);
        onToast?.('error', msg);
      }
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleSyncInstructions = async (projectId: string) => {
    if (syncingInstructions) {
      return;
    }
    setSyncingInstructions(true);
    setActionError(null);
    try {
      const result = await executeWithAuthRecovery(
        (token) => syncProjectInstructionsOnServer(apiBaseUrl, projectId, token),
        {
          authPromptNotice:
            'Enter your Bureauhaus Bearer token to sync agent instruction files.',
        },
      );
      setSyncResult(result);
      await loadDetails(projectId);
      const msg =
        result.updated_files.length > 0
          ? `Synced ${result.updated_files.join(', ')}`
          : 'Agent instruction files already up to date';
      onToast?.('info', msg);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        const msg = getErrorMessage(err, 'Failed to sync agent instruction files');
        setActionError(msg);
        onToast?.('error', msg);
      }
    } finally {
      setSyncingInstructions(false);
    }
  };

  const handleAddSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedPath = addRepoPath.trim();
    if (trimmedPath.length === 0) {
      setAddError('Repository or file path is required.');
      return;
    }
    if (addingProject) {
      return;
    }

    setAddingProject(true);
    setAddError(null);
    try {
      const trimmedName = addDisplayName.trim();
      const added = await executeWithAuthRecovery(
        (token) =>
          registerProjectOnServer(apiBaseUrl, token, {
            repo_path: trimmedPath,
            name: trimmedName.length > 0 ? trimmedName : undefined,
            auto_init: true,
            activate: true,
          }),
        {
          authPromptNotice: 'Enter your Bureauhaus Bearer token to register a project.',
        },
      );
      setAddRepoPath('');
      setAddDisplayName('');
      setShowAddForm(false);
      setSelectedProjectId(added.project.id);
      await onProjectsChanged(added.project.id);
      await loadDetails(added.project.id);
      onToast?.('info', `Added & activated project ${added.project.name}`);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        setAddError(getErrorMessage(err, 'Failed to register project'));
      }
    } finally {
      setAddingProject(false);
    }
  };

  const handleRegisterDiscovered = async (
    candidate: DiscoveredWorkspaceCandidate,
  ) => {
    if (registeringCandidatePath !== null) {
      return;
    }
    setRegisteringCandidatePath(candidate.repo_path);
    setActionError(null);
    try {
      const added = await executeWithAuthRecovery(
        (token) =>
          registerProjectOnServer(apiBaseUrl, token, {
            repo_path: candidate.repo_path,
            name: candidate.name,
            auto_init: true,
            activate: true,
          }),
        {
          authPromptNotice: 'Enter your Bureauhaus Bearer token to register a project.',
        },
      );
      setSelectedProjectId(added.project.id);
      await onProjectsChanged(added.project.id);
      await Promise.all([loadDetails(added.project.id), loadDiscovery()]);
      onToast?.('info', `Added & activated project ${added.project.name}`);
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
        const msg = getErrorMessage(err, 'Failed to register discovered repository');
        setActionError(msg);
        onToast?.('error', msg);
      }
    } finally {
      setRegisteringCandidatePath(null);
    }
  };

  const canRemoveProjects = projects.length > 1;
  const activeDetails =
    details && inspectedProject && details.project.id === inspectedProject.id
      ? details
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Project Manager"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-[var(--bh-dept-core)]" />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Project Workspaces
            </h2>
            <span
              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {String(projects.length)} registered
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowAddForm((prev) => !prev);
                setAddError(null);
              }}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] px-2.5 py-1 text-[11px] font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[rgba(43,179,163,0.24)]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              {showAddForm ? 'Hide Add Form' : 'Add Project'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close project manager"
              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {showAddForm && (
          <form
            onSubmit={(e) => void handleAddSubmit(e)}
            className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-4 py-3"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--bh-text-secondary)]">
                Register Repository or File Inside Repository
              </span>
            </div>
            {addError && (
              <div
                role="alert"
                className="mb-2.5 rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[11px] text-[#e07a63]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {addError}
              </div>
            )}
            <div className="grid gap-2.5 sm:grid-cols-[1.6fr_1fr_auto]">
              <input
                type="text"
                value={addRepoPath}
                onChange={(e) => setAddRepoPath(e.target.value)}
                placeholder="/Users/you/Projects/my-repo or path/to/file"
                aria-label="Repository or file path"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
              <input
                type="text"
                value={addDisplayName}
                onChange={(e) => setAddDisplayName(e.target.value)}
                placeholder="Display name (optional)"
                aria-label="Project display name"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
              />
              <button
                type="submit"
                disabled={addingProject || addRepoPath.trim().length === 0}
                className="inline-flex items-center justify-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.18)] px-3 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.28)] disabled:opacity-50"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                {addingProject ? 'Registering...' : 'Add & Switch'}
              </button>
            </div>
          </form>
        )}

        {actionError && (
          <div
            role="alert"
            className="mx-4 mt-3 rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[11px] text-[#e07a63]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {actionError}
          </div>
        )}

        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--bh-border-hairline)] md:grid-cols-[290px_1fr] md:divide-x md:divide-y-0">
          <aside
            aria-label="Registered Projects"
            className="overflow-y-auto bg-[var(--bh-bg-canvas)] p-3"
          >
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
              Registered Projects
            </div>
            {projects.length === 0 ? (
              <div className="rounded border border-dashed border-[var(--bh-border-hairline)] px-3 py-4 text-center text-xs text-[var(--bh-text-muted)]">
                No projects registered yet.
              </div>
            ) : (
              <ul className="space-y-2">
                {projects.map((project) => {
                  const isActive =
                    project.id === activeProjectId || project.is_active;
                  const isSelected = project.id === inspectedProject?.id;
                  const isRenaming = renamingProjectId === project.id;
                  const isConfirmingRemove = confirmRemoveId === project.id;

                  return (
                    <li
                      key={project.id}
                      className={`rounded border p-2.5 transition-colors ${
                        isSelected
                          ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.08)]'
                          : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] hover:border-[var(--bh-text-muted)]'
                      }`}
                    >
                      {isRenaming ? (
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveRename(project.id);
                              }
                            }}
                            aria-label={`Rename ${project.name}`}
                            autoFocus
                            className="w-full rounded border border-[var(--bh-dept-core)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs text-[var(--bh-text-primary)] outline-none"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={cancelRename}
                              disabled={renamingBusy}
                              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveRename(project.id)}
                              disabled={renamingBusy || renameDraft.trim().length === 0}
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.18)] px-2 py-0.5 text-[10px] font-medium text-[var(--bh-text-primary)] disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSelectProject(project.id)}
                            className="w-full text-left"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-[var(--bh-text-primary)]">
                                {project.name}
                              </span>
                              {isActive && (
                                <span
                                  className="shrink-0 rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.14)] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#2bb3a3]"
                                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                                >
                                  Active
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-1 truncate text-[10px] text-[var(--bh-text-muted)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                              title={project.repo_path}
                            >
                              {project.repo_path}
                            </div>
                          </button>

                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {!isActive && (
                              <button
                                type="button"
                                onClick={() => void handleSwitch(project.id)}
                                disabled={switchingId !== null}
                                className="inline-flex items-center gap-1 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] px-2 py-0.5 text-[10px] font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.24)] disabled:opacity-50"
                              >
                                <ArrowRightLeft className="h-2.5 w-2.5" />
                                {switchingId === project.id ? 'Switching...' : 'Switch'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => beginRename(project)}
                              aria-label={`Rename ${project.name}`}
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                            >
                              <Pencil className="h-2.5 w-2.5" />
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmRemoveId((prev) =>
                                  prev === project.id ? null : project.id,
                                )
                              }
                              disabled={!canRemoveProjects || removingBusy}
                              title={
                                canRemoveProjects
                                  ? 'Remove project from registry'
                                  : 'Cannot remove the only registered project'
                              }
                              aria-label={`Remove ${project.name}`}
                              className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[10px] text-[#e07a63] hover:border-[rgba(224,122,99,0.5)] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                              Remove
                            </button>
                          </div>

                          {isConfirmingRemove && canRemoveProjects && (
                            <div className="mt-2 rounded border border-[rgba(224,122,99,0.45)] bg-[rgba(224,122,99,0.1)] p-2">
                              <div className="text-[10px] text-[var(--bh-text-primary)]">
                                Unregister <strong>{project.name}</strong>? Files on disk are kept.
                              </div>
                              <div className="mt-1.5 flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveId(null)}
                                  disabled={removingBusy}
                                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--bh-text-secondary)]"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleConfirmRemove(project)}
                                  disabled={removingBusy}
                                  className="rounded border border-[#e07a63] bg-[rgba(224,122,99,0.22)] px-2 py-0.5 text-[10px] font-medium text-[#ffd7ce] disabled:opacity-50"
                                >
                                  {removingBusy ? 'Removing...' : 'Confirm Remove'}
                                </button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {discovery && discovery.roots.length > 0 && (
              <div
                aria-label="Discover Mounted Repos"
                className="mt-4 border-t border-[var(--bh-border-hairline)] pt-3"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                    Discover Mounted Repos
                  </span>
                  <span
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[9px] text-[var(--bh-text-secondary)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {String(discovery.candidates.length)}
                  </span>
                </div>
                {discovery.candidates.length === 0 ? (
                  <div className="rounded border border-dashed border-[var(--bh-border-hairline)] px-3 py-2.5 text-[11px] text-[var(--bh-text-muted)]">
                    No repositories found in {discovery.roots.join(', ')}.
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {discovery.candidates.map((candidate) => {
                      const isRegistering =
                        registeringCandidatePath === candidate.repo_path;
                      return (
                        <li
                          key={candidate.repo_path}
                          className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-[var(--bh-text-primary)]">
                              {candidate.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {candidate.has_bureauhaus_db && (
                                <span
                                  className="rounded border border-[rgba(224,166,62,0.45)] bg-[rgba(224,166,62,0.12)] px-1.5 py-0.5 text-[9px] text-[#e0a63e]"
                                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                                >
                                  DB
                                </span>
                              )}
                              {candidate.already_registered ? (
                                <span
                                  className="rounded border border-[rgba(43,179,163,0.4)] bg-[rgba(43,179,163,0.12)] px-1.5 py-0.5 text-[9px] font-medium text-[#2bb3a3]"
                                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                                >
                                  Registered
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRegisterDiscovered(candidate)
                                  }
                                  disabled={registeringCandidatePath !== null}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] px-2 py-0.5 text-[10px] font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.24)] disabled:opacity-50"
                                >
                                  <FolderPlus className="h-2.5 w-2.5" />
                                  {isRegistering ? 'Registering...' : 'Register'}
                                </button>
                              )}
                            </div>
                          </div>
                          <div
                            className="mt-1 truncate text-[10px] text-[var(--bh-text-muted)]"
                            style={{ fontFamily: 'var(--bh-font-mono)' }}
                            title={candidate.repo_path}
                          >
                            {candidate.repo_path}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </aside>

          <section
            aria-label="Project Details"
            className="overflow-y-auto bg-[var(--bh-bg-surface)] p-4 text-xs"
          >
            {!inspectedProject ? (
              <div className="flex h-full items-center justify-center text-xs text-[var(--bh-text-muted)]">
                Select a project to inspect its workspace details.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--bh-border-hairline)] pb-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3
                        className="truncate text-base font-semibold text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-display)' }}
                      >
                        {inspectedProject.name}
                      </h3>
                      <span
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {inspectedProject.id}
                      </span>
                    </div>
                    <div
                      className="mt-1 break-all text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {inspectedProject.repo_path}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSyncInstructions(inspectedProject.id)}
                    disabled={
                      syncingInstructions ||
                      (activeDetails !== null && !activeDetails.repo_exists)
                    }
                    className="inline-flex shrink-0 items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3 py-1.5 text-[11px] font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[rgba(43,179,163,0.26)] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncingInstructions ? 'animate-spin' : ''}`}
                    />
                    {syncingInstructions ? 'Syncing...' : 'Sync Agent Files'}
                  </button>
                </div>

                {loadingDetails && !activeDetails && (
                  <div
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-[11px] text-[var(--bh-text-secondary)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    Loading workspace diagnostics...
                  </div>
                )}

                {detailsError && (
                  <div
                    role="alert"
                    className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[11px] text-[#e07a63]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {detailsError}
                  </div>
                )}

                {syncResult && (
                  <div
                    role="status"
                    className="rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.1)] px-3 py-2 text-[11px]"
                  >
                    <div className="font-medium text-[#2bb3a3]">
                      {syncResult.updated_files.length > 0
                        ? 'Synced agent instruction files:'
                        : 'Instruction files already up to date.'}
                    </div>
                    {syncResult.updated_files.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {syncResult.updated_files.map((fileName) => (
                          <span
                            key={fileName}
                            className="inline-flex items-center gap-1 rounded border border-[rgba(43,179,163,0.45)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[10px] text-[#2bb3a3]"
                            style={{ fontFamily: 'var(--bh-font-mono)' }}
                          >
                            <Check className="h-3 w-3" />
                            {fileName}
                            {syncResult.bytes_by_file[fileName] !== undefined
                              ? ` (${formatProjectByteSize(syncResult.bytes_by_file[fileName])})`
                              : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeDetails && (
                  <>
                    {!activeDetails.repo_exists && (
                      <div className="flex items-center gap-2 rounded border border-[rgba(224,166,62,0.5)] bg-[rgba(224,166,62,0.12)] px-3 py-2 text-[11px] text-[#e0a63e]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Repository directory was not found on disk.</span>
                      </div>
                    )}

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Database className="h-3 w-3 text-[var(--bh-dept-core)]" />
                          <span>SQLite Store</span>
                        </div>
                        <div
                          className="mt-1.5 text-xs font-semibold text-[var(--bh-text-primary)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {activeDetails.db_exists
                            ? formatProjectByteSize(activeDetails.db_size_bytes)
                            : 'Not initialized'}
                        </div>
                        <div
                          className="mt-1 break-all text-[10px] text-[var(--bh-text-muted)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {activeDetails.project.db_path}
                        </div>
                      </div>

                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Bot className="h-3 w-3 text-[var(--bh-dept-core)]" />
                          <span>Live Activity</span>
                        </div>
                        <div className="mt-2 flex items-center gap-4 text-xs">
                          <div>
                            <span
                              className="text-sm font-semibold text-[var(--bh-text-primary)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                            >
                              {String(activeDetails.active_agent_count)}
                            </span>{' '}
                            <span className="text-[11px] text-[var(--bh-text-secondary)]">
                              active agents
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <ShieldAlert className="h-3.5 w-3.5 text-[#e0a63e]" />
                            <span
                              className="text-sm font-semibold text-[var(--bh-text-primary)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                            >
                              {String(activeDetails.pending_decision_count)}
                            </span>{' '}
                            <span className="text-[11px] text-[var(--bh-text-secondary)]">
                              pending decisions
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                        Board Card Counts
                      </div>
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                        {PROJECT_DETAIL_COLUMNS.map((col) => {
                          const count = activeDetails.card_counts
                            ? activeDetails.card_counts[col.key]
                            : 0;
                          return (
                            <div
                              key={col.key}
                              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-center"
                            >
                              <div
                                className="text-[9px] uppercase tracking-wide"
                                style={{ color: col.accent }}
                              >
                                {col.label}
                              </div>
                              <div
                                className="mt-0.5 text-sm font-semibold text-[var(--bh-text-primary)]"
                                style={{ fontFamily: 'var(--bh-font-mono)' }}
                              >
                                {String(count)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Folder className="h-3 w-3 text-[var(--bh-dept-core)]" />
                          <span>Detected Agent Folders</span>
                        </div>
                        {activeDetails.detected_dot_folders.length === 0 ? (
                          <div className="text-[11px] text-[var(--bh-text-muted)]">
                            None detected at repository root
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {activeDetails.detected_dot_folders.map((folder) => (
                              <span
                                key={folder}
                                className="rounded border border-[rgba(43,179,163,0.4)] bg-[rgba(43,179,163,0.12)] px-2 py-0.5 text-[10px] text-[#2bb3a3]"
                                style={{ fontFamily: 'var(--bh-font-mono)' }}
                              >
                                {folder}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <FileText className="h-3 w-3 text-[#e0a63e]" />
                          <span>Detected Instruction Files</span>
                        </div>
                        {activeDetails.detected_agent_files.length === 0 ? (
                          <div className="text-[11px] text-[var(--bh-text-muted)]">
                            None detected yet — click Sync Agent Files
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {activeDetails.detected_agent_files.map((fileName) => (
                              <span
                                key={fileName}
                                className="rounded border border-[rgba(224,166,62,0.4)] bg-[rgba(224,166,62,0.12)] px-2 py-0.5 text-[10px] text-[#e0a63e]"
                                style={{ fontFamily: 'var(--bh-font-mono)' }}
                              >
                                {fileName}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
