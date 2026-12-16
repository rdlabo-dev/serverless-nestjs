// A per-turn route over the three ordered capability tiers. The host keeps
// model objects and credentials. Missing prices never imply a free request.
#[derive(Default)]
pub struct Route {
    cursor: usize,
    eligible: [bool; 3],
    prices: [Option<(f64, f64)>; 3],
}

impl Route {
    pub fn begin(
        &mut self,
        classified: bool,
        routine: bool,
        advanced: bool,
        confidence: f64,
        threshold: f64,
        reasoning: bool,
    ) -> usize {
        let confident = routine && confidence >= threshold && confidence <= 1.0;
        let minimum = if advanced {
            2
        } else if reasoning || (classified && !confident) {
            1
        } else {
            0
        };
        *self = Self {
            cursor: minimum,
            ..Self::default()
        };
        minimum
    }

    pub fn offer(&mut self, tier: usize, input: f64, output: f64, cached: f64, success: f64) {
        if tier >= self.eligible.len() {
            return;
        }
        self.eligible[tier] = true;
        self.prices[tier] = if ![input, output, cached, success]
            .iter()
            .all(|n| n.is_finite() && *n >= 0.0)
            || success > 1.0
        {
            None
        } else if success == 0.0 {
            Some((f64::INFINITY, f64::INFINITY))
        } else {
            Some((input / success, output / success))
        };
    }
}

impl Iterator for Route {
    type Item = usize;

    fn next(&mut self) -> Option<usize> {
        let mut remaining = (self.cursor..self.eligible.len()).filter(|&i| self.eligible[i]);
        let mut best = remaining.next()?;
        // Require improvement on one axis without guessing the token mix.
        for i in remaining {
            if let (Some((a, b)), Some((x, y))) = (self.prices[best], self.prices[i]) {
                if x <= a && y <= b && (x < a || y < b) {
                    best = i;
                }
            }
        }
        self.cursor = best + 1;
        Some(best)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_resets_eligibility_and_never_guesses_missing_prices() {
        let mut route = Route::default();
        assert_eq!(route.begin(false, false, false, f64::NAN, 0.8, false), 0);
        route.offer(0, 1., 2., 0., 0.);
        route.offer(1, 1., 2., 0., 1.);
        route.offer(2, 0., 0., -1., 1.);
        assert_eq!(route.by_ref().collect::<Vec<_>>(), [1, 2]);
        assert_eq!(route.begin(true, true, false, f64::NAN, 0.8, false), 1);
        route.offer(0, 0., 0., 0., 1.);
        assert_eq!(route.next(), None);
        route.offer(1, f64::NAN, 2., 0., 1.);
        route.offer(2, 0., 0., 0., 1.);
        assert_eq!(route.collect::<Vec<_>>(), [1, 2]);
    }
}
