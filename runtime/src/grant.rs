// Native hosts supply strings. The npm ABI supplies request-local interned IDs.
pub struct Grant<T> {
    pub current: Vec<T>,
    pub scopes: Vec<T>,
}

impl<T: PartialEq> Grant<T> {
    pub fn allows(&self, key: &T) -> bool {
        self.current.contains(key) && self.scopes.contains(key)
    }

    pub fn allows_all(&self, requested: &[T]) -> bool {
        requested.iter().all(|key| self.allows(key))
    }

    pub fn can_issue(&self, requested: &[T], issue: &T) -> bool {
        !requested.is_empty()
            && !requested.contains(issue)
            && self.allows(issue)
            && self.allows_all(requested)
    }

    pub fn can_delegate(
        &self,
        active: &[T],
        requested: &[T],
        required: &[T],
        issue: T,
        now: u64,
        expires: u64,
        parent: u64,
    ) -> bool {
        now < expires
            && expires <= parent
            && parent < (1 << 53)
            && self.can_issue(requested, &issue)
            && required.iter().all(|p| requested.contains(p))
            && active.contains(&issue)
            && requested.iter().all(|p| active.contains(p))
    }
}

pub fn approval_unavailable(action: bool, can_approve: bool) -> bool {
    action && !can_approve
}

pub fn catalog_access(
    visible: bool,
    unavailable: bool,
    restricted: bool,
    declared: bool,
    missing: bool,
) -> bool {
    visible && !unavailable && (!restricted || (declared && !missing))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn issuance_and_delegation_require_current_membership_and_never_transfer_issuance() {
        let grant = Grant {
            current: vec![1, 2, 3],
            scopes: vec![1, 2, 4],
        };
        assert!(grant.can_issue(&[2], &1));
        for denied in [&[][..], &[1], &[3], &[4]] {
            assert!(!grant.can_issue(denied, &1));
            assert!(!grant.can_delegate(&[1, 2, 3, 4], denied, &[], 1, 10, 20, 20));
        }
        assert!(grant.can_delegate(&[1, 2], &[2], &[2], 1, 10, 20, 20));
        assert!(!grant.can_delegate(&[1], &[2], &[], 1, 10, 20, 20));
        assert!(!grant.can_delegate(&[1, 2], &[2], &[], 1, 10, 21, 20));
    }

    #[test]
    fn undeclared_tools_are_private_even_with_no_missing_scopes() {
        assert!(!catalog_access(true, false, true, false, false));
        assert!(catalog_access(true, false, true, true, false));
        assert!(!catalog_access(true, false, true, true, true));
        assert!(catalog_access(true, false, false, false, false));
        assert!(!catalog_access(
            true,
            approval_unavailable(true, false),
            false,
            false,
            false
        ));
        assert!(!catalog_access(false, false, false, false, false));
    }
}
