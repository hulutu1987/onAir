-- 's' is one presentation of 'item' (the original or its repost).
-- Only a directly opened original exposes votes. Reposts still share comments.
SELECT $reader AS viewer, s.id, s.kind, s.target, s.publishedAt AS sharedAt, item.publishedAt, s.rank, item.payload, item.owner AS authorID,
       a.publicName AS authorName, a.avatarID AS authorAvatar,
       s.owner AS ownerID, u.publicName AS ownerName, u.avatarID AS ownerAvatar,
       original.id IS NOT NULL AS canVote,
       CASE WHEN original.id IS NOT NULL THEN (SELECT COUNT(*) FROM votes WHERE storyID = s.id AND vote = 'yes') END AS yes,
       CASE WHEN original.id IS NOT NULL THEN (SELECT COUNT(*) FROM votes WHERE storyID = s.id AND vote = 'no') END AS no,
       CASE WHEN original.id IS NOT NULL THEN (SELECT vote FROM votes WHERE storyID = s.id AND userID = $reader) END AS vote,
       EXISTS (SELECT 1 FROM stories WHERE target = item.id AND owner = $reader AND removed = 0) AS hasReposted
FROM stories s
JOIN stories item ON item.id = COALESCE(s.target, s.id)
LEFT JOIN nm_originals original ON original.id = s.id
LEFT JOIN users a ON a.id = item.owner
LEFT JOIN users u ON u.id = s.owner
WHERE s.removed = 0 AND item.removed = 0
  AND NOT EXISTS (SELECT 1 FROM blocks WHERE userID = $reader AND blocked IN (item.owner, s.owner))
  AND NOT EXISTS (SELECT 1 FROM reports WHERE userID = $reader AND storyID IN (item.id, s.id))
  AND json_extract(item.payload,'$.review.safety')='passed'
