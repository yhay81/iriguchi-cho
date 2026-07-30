WITH clean_events AS (
  SELECT name, session_id, profile_id, day, created_at
  FROM product_events
  WHERE is_qa = 0
),
profile_depth AS (
  SELECT
    profile_id,
    COUNT(DISTINCT CASE WHEN name = 'profile_opened' THEN session_id END) AS viewers,
    COUNT(DISTINCT CASE WHEN name = 'outbound_opened' THEN session_id END) AS outbound_users
  FROM clean_events
  WHERE profile_id IS NOT NULL
  GROUP BY profile_id
),
profile_continuity AS (
  SELECT
    profile_id,
    MIN(CASE WHEN name = 'profile_created' THEN day END) AS created_day,
    MAX(CASE WHEN name = 'profile_updated' THEN day END) AS updated_day
  FROM clean_events
  WHERE profile_id IS NOT NULL
  GROUP BY profile_id
),
funnel AS (
  SELECT
    COUNT(DISTINCT CASE WHEN name = 'visited' THEN session_id END) AS users,
    COUNT(DISTINCT CASE WHEN name = 'profile_created' THEN session_id END) AS creators,
    COUNT(DISTINCT CASE WHEN name = 'profile_updated' THEN session_id END) AS editors,
    COUNT(DISTINCT CASE WHEN name = 'profile_opened' THEN session_id END) AS profile_viewers,
    COUNT(DISTINCT CASE WHEN name = 'outbound_opened' THEN session_id END) AS outbound_users,
    COUNT(DISTINCT CASE WHEN name = 'profile_reported' THEN session_id END) AS reporters,
    COUNT(DISTINCT CASE WHEN name = 'profile_deleted' THEN session_id END) AS deleters,
    COUNT(DISTINCT CASE WHEN name = 'returned' THEN session_id END) AS returned
  FROM clean_events
)
SELECT
  funnel.*,
  (SELECT COUNT(*) FROM profiles WHERE status = 'active') AS active_profiles,
  (SELECT COUNT(*) FROM profiles WHERE status = 'hidden') AS hidden_profiles,
  (SELECT COUNT(*) FROM profile_depth WHERE viewers >= 3) AS profiles_with_three_viewers,
  (SELECT COUNT(*) FROM profile_depth WHERE outbound_users >= 2) AS profiles_with_two_outbound_users,
  (
    SELECT COUNT(*)
    FROM profile_depth
    WHERE viewers >= 3 AND outbound_users >= 2
  ) AS qualified_profiles,
  (
    SELECT COUNT(*)
    FROM profile_continuity
    WHERE created_day IS NOT NULL
      AND updated_day IS NOT NULL
      AND updated_day > created_day
  ) AS profiles_updated_later
FROM funnel;
