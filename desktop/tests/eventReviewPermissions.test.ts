import { describe, expect, it } from 'vitest';

function getUiPermissions(viewer: {
  isAdmin: boolean;
  isLead?: boolean;
  isReviewer: boolean;
  canReview: boolean;
  canFinalize?: boolean;
  canManageReviewers?: boolean;
}) {
  const canManageReviewers = Boolean(viewer.canManageReviewers ?? (viewer.isAdmin || viewer.isLead));
  const canFinalize = Boolean(viewer.canFinalize ?? (viewer.isAdmin || viewer.isLead));
  return {
    canSeeReviewersButton: true,
    canManageReviewers,
    canPromoteOrDemote: viewer.isAdmin,
    canRemoveReviewer: (targetRole: 'reviewer' | 'lead') =>
      viewer.isAdmin || (Boolean(viewer.isLead) && targetRole !== 'lead'),
    canFinalize,
    canSeeConfigButton: viewer.canReview,
  };
}

describe('EventBeatmapReviewModule UI permissions', () => {
  it('shows read-only reviewers button to guests and normal users without config or manage actions', () => {
    const guest = getUiPermissions({ isAdmin: false, isLead: false, isReviewer: false, canReview: false });
    expect(guest.canSeeReviewersButton).toBe(true);
    expect(guest.canManageReviewers).toBe(false);
    expect(guest.canPromoteOrDemote).toBe(false);
    expect(guest.canFinalize).toBe(false);
    expect(guest.canSeeConfigButton).toBe(false);
  });

  it('shows config button and read-only reviewers button to reviewers', () => {
    const reviewer = getUiPermissions({ isAdmin: false, isLead: false, isReviewer: true, canReview: true });
    expect(reviewer.canSeeReviewersButton).toBe(true);
    expect(reviewer.canManageReviewers).toBe(false);
    expect(reviewer.canPromoteOrDemote).toBe(false);
    expect(reviewer.canRemoveReviewer('reviewer')).toBe(false);
    expect(reviewer.canFinalize).toBe(false);
    expect(reviewer.canSeeConfigButton).toBe(true);
  });

  it('grants finalize and normal-reviewer management to leads without role promotion', () => {
    const lead = getUiPermissions({
      isAdmin: false,
      isLead: true,
      isReviewer: true,
      canReview: true,
      canFinalize: true,
      canManageReviewers: true,
    });
    expect(lead.canManageReviewers).toBe(true);
    expect(lead.canPromoteOrDemote).toBe(false);
    expect(lead.canRemoveReviewer('reviewer')).toBe(true);
    expect(lead.canRemoveReviewer('lead')).toBe(false);
    expect(lead.canFinalize).toBe(true);
    expect(lead.canSeeConfigButton).toBe(true);
  });

  it('grants full permissions to admins', () => {
    const admin = getUiPermissions({ isAdmin: true, isLead: false, isReviewer: false, canReview: true });
    expect(admin.canManageReviewers).toBe(true);
    expect(admin.canPromoteOrDemote).toBe(true);
    expect(admin.canRemoveReviewer('reviewer')).toBe(true);
    expect(admin.canRemoveReviewer('lead')).toBe(true);
    expect(admin.canFinalize).toBe(true);
    expect(admin.canSeeConfigButton).toBe(true);
  });
});
