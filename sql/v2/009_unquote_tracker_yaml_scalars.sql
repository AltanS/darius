-- Repair YAML-quoted tracker scalars imported before parseFrontmatter unquoted scalars.
-- Idempotent: only unquotes valid YAML single/double-quoted scalars and verifies milestone
-- titles against the raw frontmatter `name:` line in `readme_md` so literal heading quotes
-- stay untouched.

BEGIN;

-- 1a. Single-quoted milestone titles (including '' -> ' YAML escapes) matching frontmatter name:.
UPDATE milestones
SET title = replace(substring(title FROM 2 FOR length(title) - 2), '''''', '''')
WHERE length(title) > 2
  AND left(title, 1) = ''''
  AND right(title, 1) = ''''
  AND replace(substring(title FROM 2 FOR length(title) - 2), '''''', '') NOT LIKE '%''%'
  AND btrim(
    COALESCE(
      (regexp_match(
        COALESCE((regexp_match(readme_md, '^---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)', 's'))[1], ''),
        '^name:[ \t]*([^\r\n]+)$',
        'ni'
      ))[1],
      ''
    )
  ) = title
  AND btrim(replace(substring(title FROM 2 FOR length(title) - 2), '''''', '''')) <> '';

-- 1b. Double-quoted milestone titles matching frontmatter name: (no unescaped internal quotes).
UPDATE milestones
SET title = regexp_replace(substring(title FROM 2 FOR length(title) - 2), '\\(["\\])', '\1', 'g')
WHERE length(title) > 2
  AND left(title, 1) = '"'
  AND right(title, 1) = '"'
  AND substring(title FROM 2 FOR length(title) - 2) !~ '(^|[^\\])(\\\\)*\\$'
  AND regexp_replace(substring(title FROM 2 FOR length(title) - 2), '\\(["\\nrt/])', '', 'g') NOT LIKE '%"%'
  AND btrim(
    COALESCE(
      (regexp_match(
        COALESCE((regexp_match(readme_md, '^---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)', 's'))[1], ''),
        '^name:[ \t]*([^\r\n]+)$',
        'ni'
      ))[1],
      ''
    )
  ) = title
  AND btrim(regexp_replace(substring(title FROM 2 FOR length(title) - 2), '\\(["\\])', '\1', 'g')) <> '';

-- 2a. Single-quoted milestone owners.
UPDATE milestones
SET owner = NULLIF(replace(substring(owner FROM 2 FOR length(owner) - 2), '''''', ''''), '')
WHERE owner IS NOT NULL
  AND length(owner) >= 2
  AND left(owner, 1) = ''''
  AND right(owner, 1) = ''''
  AND replace(substring(owner FROM 2 FOR length(owner) - 2), '''''', '') NOT LIKE '%''%';

-- 2b. Double-quoted milestone owners.
UPDATE milestones
SET owner = NULLIF(regexp_replace(substring(owner FROM 2 FOR length(owner) - 2), '\\(["\\])', '\1', 'g'), '')
WHERE owner IS NOT NULL
  AND length(owner) >= 2
  AND left(owner, 1) = '"'
  AND right(owner, 1) = '"'
  AND substring(owner FROM 2 FOR length(owner) - 2) !~ '(^|[^\\])(\\\\)*\\$'
  AND regexp_replace(substring(owner FROM 2 FOR length(owner) - 2), '\\(["\\nrt/])', '', 'g') NOT LIKE '%"%';

-- 3. Single- and double-quoted spec dependency refs (e.g. '01', "03").
UPDATE specs
SET depends_on_refs = ARRAY(
  SELECT
    CASE
      WHEN length(d) >= 2
        AND left(d, 1) = ''''
        AND right(d, 1) = ''''
        AND replace(substring(d FROM 2 FOR length(d) - 2), '''''', '') NOT LIKE '%''%'
      THEN replace(substring(d FROM 2 FOR length(d) - 2), '''''', '''')
      WHEN length(d) >= 2
        AND left(d, 1) = '"'
        AND right(d, 1) = '"'
        AND substring(d FROM 2 FOR length(d) - 2) !~ '(^|[^\\])(\\\\)*\\$'
        AND regexp_replace(substring(d FROM 2 FOR length(d) - 2), '\\(["\\nrt/])', '', 'g') NOT LIKE '%"%'
      THEN regexp_replace(substring(d FROM 2 FOR length(d) - 2), '\\(["\\])', '\1', 'g')
      ELSE d
    END
  FROM unnest(depends_on_refs) WITH ORDINALITY AS t(d, ord)
  ORDER BY ord
)
WHERE EXISTS (
  SELECT 1
  FROM unnest(depends_on_refs) AS d
  WHERE (
    length(d) >= 2
    AND left(d, 1) = ''''
    AND right(d, 1) = ''''
    AND replace(substring(d FROM 2 FOR length(d) - 2), '''''', '') NOT LIKE '%''%'
  ) OR (
    length(d) >= 2
    AND left(d, 1) = '"'
    AND right(d, 1) = '"'
    AND substring(d FROM 2 FOR length(d) - 2) !~ '(^|[^\\])(\\\\)*\\$'
    AND regexp_replace(substring(d FROM 2 FOR length(d) - 2), '\\(["\\nrt/])', '', 'g') NOT LIKE '%"%'
  )
);

COMMIT;
