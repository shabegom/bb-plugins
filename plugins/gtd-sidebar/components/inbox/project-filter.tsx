import { useMemo } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "@/lib/portal-scope";

export interface FilterableProject {
  id: string;
  name: string;
  /** Threads currently in the inbox for this project, after search. */
  threadCount: number;
}

/**
 * The project filter: a checkbox per project, checked when it is shown.
 *
 * A multi-select rather than the single "scope" this replaced, because the
 * question people actually have is not "which one project am I looking at"
 * but "stop showing me these two". A scope picker answers that only by
 * flipping to one project at a time and losing the rest.
 *
 * Checked means visible, and the stored set is the hidden ids — the inverse.
 * Subtractive is what makes a brand-new project appear without being chosen;
 * see `hideFilteredProjects`.
 */
export function ProjectFilter({
  projects,
  hiddenProjectIds,
  onToggleProject,
  onShowAll,
  onShowOnly,
  disabled,
}: {
  projects: readonly FilterableProject[];
  hiddenProjectIds: ReadonlySet<string>;
  onToggleProject: (projectId: string, visible: boolean) => void;
  onShowAll: () => void;
  /** Hide every project but this one — the old scope picker, one click. */
  onShowOnly: (projectId: string) => void;
  /** True until preferences load, so the trigger cannot lie about the count. */
  disabled: boolean;
}) {
  const hiddenCount = useMemo(
    () => projects.filter((project) => hiddenProjectIds.has(project.id)).length,
    [hiddenProjectIds, projects],
  );
  const allVisible = hiddenCount === 0;

  // The label carries the state, because the filter is otherwise invisible
  // once the menu is closed — and a hidden filter that silently drops threads
  // is the failure mode worth spending a word on. "All projects" when nothing
  // is hidden; the project's own name when exactly one is left, which is the
  // case the old scope picker covered and the one most likely to be mistaken
  // for an empty inbox.
  const visible = projects.filter((project) => !hiddenProjectIds.has(project.id));
  const [onlyVisible] = visible;
  const label = allVisible
    ? "All projects"
    : onlyVisible === undefined
      ? "No projects shown"
      : visible.length === 1
        ? onlyVisible.name
        : `${visible.length} projects`;

  return (
    // `modal={false}`: a modal Radix menu marks everything outside it
    // `aria-hidden` and locks scrolling on the body. On iOS Safari — which is
    // what the installed PWA runs — mutating the app root that way can force a
    // style recalculation across the whole tree and stall the interaction, and
    // the scroll lock leaves the list behind the menu dead to touch. Nothing
    // here needs modality: the menu still closes on an outside press.
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        {/* Ghost trigger, matching the control this replaced: no border and no
            filled track, so it reads as a label until you hover it. */}
        <button
          type="button"
          aria-label={`Filter projects: ${label}`}
          className={cn(
            "flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted-foreground",
            "hover:bg-sidebar-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <span className="min-w-0 truncate">{label}</span>
          {/* The count is the only thing on screen when the menu is closed
              that says a filter is on at all. */}
          {hiddenCount > 0 ? (
            <span className="shrink-0 rounded bg-sidebar-accent px-1 text-2xs tabular-nums">
              {hiddenCount} hidden
            </span>
          ) : null}
          <Icon name="ChevronDown" className="size-3 shrink-0 opacity-50" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          {...usePortalScopeProps()}
          align="start"
          sideOffset={4}
          className="z-50 max-h-96 min-w-52 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <DropdownMenu.Item
            // `disabled` rather than hidden: a menu whose first row moves
            // depending on state is a menu you cannot build muscle memory for.
            disabled={allVisible}
            onSelect={onShowAll}
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
          >
            {/* Indented past a checkbox-width gutter so its text lines up with
                the project names below rather than sitting proud of them. */}
            <span className="size-3.5 shrink-0" />
            Show all projects
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          {projects.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">No projects</p>
          ) : (
            projects.map((project) => {
              const isVisible = !hiddenProjectIds.has(project.id);
              return (
                <DropdownMenu.CheckboxItem
                  key={project.id}
                  checked={isVisible}
                  // Radix closes on select by default. A filter is almost
                  // always adjusted more than once per opening, so closing
                  // after the first checkbox would make hiding three projects
                  // three round trips through the trigger.
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) => onToggleProject(project.id, checked === true)}
                  className="group flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center rounded border border-border">
                    <DropdownMenu.ItemIndicator>
                      <Icon name="Check" className="size-3" />
                    </DropdownMenu.ItemIndicator>
                  </span>
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                    {project.threadCount}
                  </span>
                  {/* "Only" is the old single-scope picker kept as one click,
                      for the case where you want one project and hiding the
                      other nine one at a time is the wrong interaction.
                      A button inside the row, so it costs no extra height. */}
                  <button
                    type="button"
                    // The row is a menu item; without this the click selects
                    // the checkbox underneath as well and the two fight.
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onShowOnly(project.id);
                    }}
                    // Hidden until hover on a pointer that HAS hover; always visible on a
                    // coarse pointer, where `group-hover` never fires and the
                    // control would otherwise not exist at all.
                    className="shrink-0 rounded px-1 text-2xs text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus:opacity-100 focus:outline-none group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100"
                  >
                    only
                  </button>
                </DropdownMenu.CheckboxItem>
              );
            })
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
