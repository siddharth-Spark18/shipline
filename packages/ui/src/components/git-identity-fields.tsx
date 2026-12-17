import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface GitIdentity {
  name: string;
  email: string;
}

/** What `ApiError.details` of a 409 `git-identity` carries: what git already knows (either may be missing). */
export function identityFromDetails(details: unknown): GitIdentity {
  const d = (details ?? {}) as { name?: string | null; email?: string | null };
  return { name: d.name ?? '', email: d.email ?? '' };
}

export const identityReady = (i: GitIdentity) => Boolean(i.name.trim() && i.email.trim());

/**
 * The name and email git needs for the first commit, saved for all your repos. Shared by the "Initialize git here" dialog and
 * the new-project card. `idPrefix` keeps the field ids unique per use.
 */
export function GitIdentityFields({
  idPrefix,
  identity,
  onChange,
}: {
  idPrefix: string;
  identity: GitIdentity;
  onChange: (identity: GitIdentity) => void;
}) {
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Git needs your name and email for that first commit. Saved for all your repos.
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idPrefix}-name`}>Name</Label>
        <Input
          id={`${idPrefix}-name`}
          autoComplete="name"
          value={identity.name}
          onChange={(e) => onChange({ ...identity, name: e.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idPrefix}-email`}>Email</Label>
        <Input
          id={`${idPrefix}-email`}
          type="email"
          autoComplete="email"
          value={identity.email}
          onChange={(e) => onChange({ ...identity, email: e.target.value })}
        />
      </div>
    </>
  );
}
