import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnCounts } from '@bates/core';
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
  { key: 'backlog', label: 'Backlog', accent: 'var(--bh-state-proposed)' },
  { key: 'ready', label: 'Ready', accent: 'var(--bh-state-doing)' },
  { key: 'in_progress', label: 'In Progress', accent: 'var(--bh-dept-core)' },
  { key: 'review', label: 'Review', accent: 'var(--bh-state-review)' },
  { key: 'blocked', label: 'Blocked', accent: 'var(--bh-state-blocked)' },
  { key: 'done', label: 'Done', accent: 'var(--bh-dept-sound)' },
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
          authPromptNotice: 'Enter your Bates Bearer token to rename a project.',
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
          authPromptNotice: 'Enter your Bates Bearer token to remove a project.',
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
            'Enter your Bates Bearer token to sync agent instruction files.',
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
          authPromptNotice: 'Enter your Bates Bearer token to register a project.',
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
          authPromptNotice: 'Enter your Bates Bearer token to register a project.',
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
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
      style={{ backgroundColor: 'var(--bh-scrim)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2">
            <FolderGit2
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-[var(--bh-dept-core)]"
            />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Project Workspaces
            </h2>
            <span
              className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)] tabular-nums"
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
              className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-2.5 py-1 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)]"
              style={{
                backgroundColor:
                  'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
              }}
            >
              <FolderPlus aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              {showAddForm ? 'Hide Add Form' : 'Add Project'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close project manager"
              className="bh-touch-target inline-flex items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>

        {showAddForm && (
          <form
            onSubmit={(e) => void handleAddSubmit(e)}
            className="border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-4 py-3"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-secondary)]">
                Register Repository or File Inside Repository
              </span>
            </div>
            {addError && (
              <div
                role="alert"
                className="mb-2.5 rounded border px-3 py-2 text-xs"
                style={{
                  fontFamily: 'var(--bh-font-mono)',
                  borderColor:
                    'color-mix(in srgb, var(--bh-priority-p0) 50%, var(--bh-border-hairline))',
                  backgroundColor: 'var(--bh-priority-p0-bg)',
                  color: 'var(--bh-priority-p0)',
                }}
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
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 text-xs text-[var(--bh-text-primary)] focus:border-[var(--bh-border-active)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
              <input
                type="text"
                value={addDisplayName}
                onChange={(e) => setAddDisplayName(e.target.value)}
                placeholder="Display name (optional)"
                aria-label="Project display name"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 text-xs text-[var(--bh-text-primary)] focus:border-[var(--bh-border-active)]"
              />
              <button
                type="submit"
                disabled={addingProject || addRepoPath.trim().length === 0}
                className="bh-touch-target inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded border px-3 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{
                  borderColor: 'var(--bh-state-doing)',
                  backgroundColor: 'var(--bh-state-doing)',
                  color: 'var(--bh-on-accent)',
                }}
              >
                <FolderPlus aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {addingProject ? 'Registering...' : 'Add & Switch'}
              </button>
            </div>
          </form>
        )}

        {actionError && (
          <div
            role="alert"
            className="mx-4 mt-3 rounded border px-3 py-2 text-xs"
            style={{
              fontFamily: 'var(--bh-font-mono)',
              borderColor:
                'color-mix(in srgb, var(--bh-priority-p0) 50%, var(--bh-border-hairline))',
              backgroundColor: 'var(--bh-priority-p0-bg)',
              color: 'var(--bh-priority-p0)',
            }}
          >
            {actionError}
          </div>
        )}

        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--bh-border-hairline)] md:grid-cols-[290px_1fr] md:divide-x md:divide-y-0">
          <aside
            aria-label="Registered Projects"
            className="overflow-y-auto bg-[var(--bh-bg-canvas)] p-3"
          >
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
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
                          ? 'border-[var(--bh-dept-core)]'
                          : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] hover:border-[var(--bh-border-strong)]'
                      }`}
                      style={
                        isSelected
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--bh-dept-core) 8%, var(--bh-bg-surface))',
                            }
                          : undefined
                      }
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
                            className="w-full rounded border border-[var(--bh-dept-core)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] focus:border-[var(--bh-border-active)]"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={cancelRename}
                              disabled={renamingBusy}
                              className="bh-touch-target rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveRename(project.id)}
                              disabled={renamingBusy || renameDraft.trim().length === 0}
                              className="bh-touch-target inline-flex items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-2.5 py-1 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                              style={{
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-dept-core) 16%, var(--bh-bg-surface))',
                              }}
                            >
                              <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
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
                                  className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide"
                                  style={{
                                    fontFamily: 'var(--bh-font-mono)',
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-dept-core) 45%, transparent)',
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                                    color: 'var(--bh-dept-core)',
                                  }}
                                >
                                  Active
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-1 truncate text-xs text-[var(--bh-text-muted)]"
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
                                className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-2 py-1 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                                style={{
                                  backgroundColor:
                                    'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                                }}
                              >
                                <ArrowRightLeft
                                  aria-hidden="true"
                                  className="h-3 w-3 shrink-0"
                                />
                                {switchingId === project.id ? 'Switching...' : 'Switch'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => beginRename(project)}
                              aria-label={`Rename ${project.name}`}
                              className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                            >
                              <Pencil aria-hidden="true" className="h-3 w-3 shrink-0" />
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
                              className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs transition-colors hover:bg-[var(--bh-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                              style={{ color: 'var(--bh-priority-p0)' }}
                            >
                              <Trash2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                              Remove
                            </button>
                          </div>

                          {isConfirmingRemove && canRemoveProjects && (
                            <div
                              className="mt-2 rounded border p-2.5"
                              style={{
                                borderColor:
                                  'color-mix(in srgb, var(--bh-priority-p0) 45%, var(--bh-border-hairline))',
                                backgroundColor: 'var(--bh-priority-p0-bg)',
                              }}
                            >
                              <div className="text-xs text-[var(--bh-text-primary)]">
                                Unregister <strong>{project.name}</strong>? Files on disk are kept.
                              </div>
                              <div className="mt-2 flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveId(null)}
                                  disabled={removingBusy}
                                  className="bh-touch-target rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleConfirmRemove(project)}
                                  disabled={removingBusy}
                                  className="bh-touch-target rounded border px-2.5 py-1 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                                  style={{
                                    borderColor: 'var(--bh-priority-p0)',
                                    backgroundColor: 'var(--bh-priority-p0)',
                                    color: 'var(--bh-on-accent)',
                                  }}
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
                  <span className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                    Discover Mounted Repos
                  </span>
                  <span
                    className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-xs text-[var(--bh-text-secondary)] tabular-nums"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {String(discovery.candidates.length)}
                  </span>
                </div>
                {discovery.candidates.length === 0 ? (
                  <div className="rounded border border-dashed border-[var(--bh-border-hairline)] px-3 py-2.5 text-xs text-[var(--bh-text-muted)]">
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
                          className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-[var(--bh-text-primary)]">
                              {candidate.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {candidate.has_bates_db && (
                                <span
                                  className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium"
                                  style={{
                                    fontFamily: 'var(--bh-font-mono)',
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-priority-p1) 45%, transparent)',
                                    backgroundColor: 'var(--bh-priority-p1-bg)',
                                    color: 'var(--bh-priority-p1)',
                                  }}
                                >
                                  DB
                                </span>
                              )}
                              {candidate.already_registered ? (
                                <span
                                  className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium"
                                  style={{
                                    fontFamily: 'var(--bh-font-mono)',
                                    borderColor:
                                      'color-mix(in srgb, var(--bh-dept-core) 45%, transparent)',
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                                    color: 'var(--bh-dept-core)',
                                  }}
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
                                  className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-2 py-1 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                                  style={{
                                    backgroundColor:
                                      'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                                  }}
                                >
                                  <FolderPlus
                                    aria-hidden="true"
                                    className="h-3 w-3 shrink-0"
                                  />
                                  {isRegistering ? 'Registering...' : 'Register'}
                                </button>
                              )}
                            </div>
                          </div>
                          <div
                            className="mt-1 truncate text-xs text-[var(--bh-text-muted)]"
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
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        className="truncate text-base font-semibold text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-display)' }}
                      >
                        {inspectedProject.name}
                      </h3>
                      <span
                        className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {inspectedProject.id}
                      </span>
                    </div>
                    <div
                      className="mt-1 break-all text-xs text-[var(--bh-text-muted)]"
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
                    className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-3 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--bh-dept-core) 16%, var(--bh-bg-surface))',
                    }}
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 ${syncingInstructions ? 'animate-spin' : ''}`}
                    />
                    {syncingInstructions ? 'Syncing...' : 'Sync Agent Files'}
                  </button>
                </div>

                {loadingDetails && !activeDetails && (
                  <div
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-secondary)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    Loading workspace diagnostics...
                  </div>
                )}

                {detailsError && (
                  <div
                    role="alert"
                    className="rounded border px-3 py-2 text-xs"
                    style={{
                      fontFamily: 'var(--bh-font-mono)',
                      borderColor:
                        'color-mix(in srgb, var(--bh-priority-p0) 50%, var(--bh-border-hairline))',
                      backgroundColor: 'var(--bh-priority-p0-bg)',
                      color: 'var(--bh-priority-p0)',
                    }}
                  >
                    {detailsError}
                  </div>
                )}

                {syncResult && (
                  <div
                    role="status"
                    className="rounded border px-3 py-2 text-xs"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--bh-dept-core) 45%, var(--bh-border-hairline))',
                      backgroundColor:
                        'color-mix(in srgb, var(--bh-dept-core) 12%, var(--bh-bg-surface))',
                    }}
                  >
                    <div
                      className="font-medium"
                      style={{ color: 'var(--bh-dept-core)' }}
                    >
                      {syncResult.updated_files.length > 0
                        ? 'Synced agent instruction files:'
                        : 'Instruction files already up to date.'}
                    </div>
                    {syncResult.updated_files.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {syncResult.updated_files.map((fileName) => (
                          <span
                            key={fileName}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-xs tabular-nums"
                            style={{
                              fontFamily: 'var(--bh-font-mono)',
                              borderColor:
                                'color-mix(in srgb, var(--bh-dept-core) 45%, transparent)',
                              color: 'var(--bh-dept-core)',
                            }}
                          >
                            <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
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
                      <div
                        className="flex items-center gap-2 rounded border px-3 py-2 text-xs"
                        style={{
                          borderColor:
                            'color-mix(in srgb, var(--bh-priority-p1) 50%, var(--bh-border-hairline))',
                          backgroundColor: 'var(--bh-priority-p1-bg)',
                          color: 'var(--bh-priority-p1)',
                        }}
                      >
                        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                        <span>Repository directory was not found on disk.</span>
                      </div>
                    )}

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Database
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]"
                          />
                          <span>SQLite Store</span>
                        </div>
                        <div
                          className="mt-1.5 text-xs font-semibold text-[var(--bh-text-primary)] tabular-nums"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {activeDetails.db_exists
                            ? formatProjectByteSize(activeDetails.db_size_bytes)
                            : 'Not initialized'}
                        </div>
                        <div
                          className="mt-1 break-all text-xs text-[var(--bh-text-muted)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {activeDetails.project.db_path}
                        </div>
                      </div>

                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Bot
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]"
                          />
                          <span>Live Activity</span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-4 text-xs tabular-nums">
                          <div>
                            <span
                              className="text-sm font-semibold text-[var(--bh-text-primary)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                            >
                              {String(activeDetails.active_agent_count)}
                            </span>{' '}
                            <span className="text-xs text-[var(--bh-text-secondary)]">
                              active agents
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <ShieldAlert
                              aria-hidden="true"
                              className="h-3.5 w-3.5 shrink-0 text-[var(--bh-state-review)]"
                            />
                            <span
                              className="text-sm font-semibold text-[var(--bh-text-primary)]"
                              style={{ fontFamily: 'var(--bh-font-mono)' }}
                            >
                              {String(activeDetails.pending_decision_count)}
                            </span>{' '}
                            <span className="text-xs text-[var(--bh-text-secondary)]">
                              pending decisions
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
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
                                className="truncate text-xs font-medium uppercase tracking-wide"
                                style={{ color: col.accent }}
                              >
                                {col.label}
                              </div>
                              <div
                                className="mt-0.5 text-sm font-semibold text-[var(--bh-text-primary)] tabular-nums"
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
                        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <Folder
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]"
                          />
                          <span>Detected Agent Folders</span>
                        </div>
                        {activeDetails.detected_dot_folders.length === 0 ? (
                          <div className="text-xs text-[var(--bh-text-muted)]">
                            None detected at repository root
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {activeDetails.detected_dot_folders.map((folder) => (
                              <span
                                key={folder}
                                className="shrink-0 whitespace-nowrap rounded border px-2 py-0.5 text-xs"
                                style={{
                                  fontFamily: 'var(--bh-font-mono)',
                                  borderColor:
                                    'color-mix(in srgb, var(--bh-dept-core) 45%, transparent)',
                                  backgroundColor:
                                    'color-mix(in srgb, var(--bh-dept-core) 12%, var(--bh-bg-surface))',
                                  color: 'var(--bh-dept-core)',
                                }}
                              >
                                {folder}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-muted)]">
                          <FileText
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-[var(--bh-state-review)]"
                          />
                          <span>Detected Instruction Files</span>
                        </div>
                        {activeDetails.detected_agent_files.length === 0 ? (
                          <div className="text-xs text-[var(--bh-text-muted)]">
                            None detected yet — click Sync Agent Files
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {activeDetails.detected_agent_files.map((fileName) => (
                              <span
                                key={fileName}
                                className="shrink-0 whitespace-nowrap rounded border px-2 py-0.5 text-xs"
                                style={{
                                  fontFamily: 'var(--bh-font-mono)',
                                  borderColor:
                                    'color-mix(in srgb, var(--bh-priority-p1) 45%, transparent)',
                                  backgroundColor: 'var(--bh-priority-p1-bg)',
                                  color: 'var(--bh-priority-p1)',
                                }}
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
