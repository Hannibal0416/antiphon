/** Where in git somebody works. */
export interface GitPlace {
  /** Missing if no branch is checked out, only a commit. */
  branch?: string;
  /** The short id of the commit, if there is no branch. */
  commit?: string;
  /** The name of its folder, if that is a worktree next to the main one. */
  worktree?: string;
}

/** Such as "main", or "fix/login · worktree shop-1a2b". */
export const placeText = ({ branch, commit, worktree }: GitPlace): string => [branch ?? commit, worktree && `worktree ${worktree}`].filter(Boolean).join(' · ');
