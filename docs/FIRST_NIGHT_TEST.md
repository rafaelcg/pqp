# The first-night test

An A/B test of a better first evening for somebody who signs up alone. Runtime
flag `first_night_test` (`FIRST_NIGHT_TEST`), global, **off by default**. Web
and desktop only: a client that does not know it never asks, so its accounts are
not in either half.

## What the test half gets

After the age gate and the profile step, one screen instead of "Onde a galera
vai ficar?":

- **Chama a galera.** Their room exists already, named "Sala de {nome}" and
  editable in place. One button copies the link (on a phone it opens the share
  sheet). The link has no expiry and no use limit. "Ir pra call" opens the room
  and joins its call.
- **Entrar numa call agora.** Only while a voice channel of the default
  community (`DEFAULT_COMMUNITY_SLUG`) that @everyone may see and enter has two
  or more real people in it, with the count. Asked again every 15 s and once
  more on the tap. No such call, no row. The join is the ordinary one.
- "Tenho um convite ou um servidor no Discord" leads to today's step, without
  its create door.
- "Depois eu vejo" (or the X) opens their room with its invite strip.

When the first person who is not the owner joins the room, one card says so
("Caio chegou na tua sala") with the call's join sound. It asks for no
permission and sends no push, so it only works while pqp is open; a tab in the
background shows the card when the person comes back to it. On this browser, for
seven days.

The control half gets today's first run, untouched.

## Who is in it

`server/src/services/first-night.ts` decides, at the end of the profile step,
for both halves alike:

- a human account under 24 hours old that has not finished the first run;
- owns no server, and is in none except by the default placement. An invited
  person has another membership and is out.

The client adds what only it can see: a visit that carried an intent (add a
person, claim a handle, enter a community, import a Discord, a jam, a waitlist)
does not ask, so it is not enrolled. The site's "create a room" button is not
such an intent: that person is who this is for.

The half is the low bit of the first byte of `sha256("first-night-2026-12:" + user id)`,
and it is stored with the time in `first_night_test`. Turning the flag off
stops enrolment and puts everybody on today's flow at once; the rows stay.

**Minors.** The age gate comes first, as always, and refuses the route like any
other. The live call is only named to a member of the community the default
placement already put them in, and only a room its whole membership may enter.

**Abuse.** The room is made once per account, ever, however often it is asked
and even if the room was deleted. `POST /api/servers` already lets an account
make more than that.

## Running it

1. Turn `first_night_test` on (controles, interruptores).
2. Leave it alone. Do not change the first run, the default placement or
   `newcomer_invite_moment` while it runs: that strip reaches only people with no
   room of their own, so in practice only the control half.
3. Decide the end date before starting, from the table below, and read the result
   once, then. Looking every few days and stopping at the first good number finds
   an effect that is not there far more often than 5% of the time.

## Reading it

Read only. Counts per half; no account, room or other person is named. A day is
a São Paulo day, because that is what the two tables keep, so "first day" is the
calendar day of enrolment and somebody who signs up at 23:50 has ten minutes of
it. Both halves are cut the same way; `company_d0_d1` is the fairer line and is
the one to decide on. Only people with eight full days behind them are counted.

`voice_seconds` grows only in a room with two or more real people, so above zero
means company. It needs `user_stats` on for the whole period.

```sql
BEGIN READ ONLY;
WITH people AS (
  SELECT f.user_id, f.arm, f.room_id,
         (f.enrolled_at AT TIME ZONE 'America/Sao_Paulo')::date AS d0
    FROM first_night_test f
   WHERE (f.enrolled_at AT TIME ZONE 'America/Sao_Paulo')::date
         <= (now() AT TIME ZONE 'America/Sao_Paulo')::date - 9
), outcomes AS (
  SELECT p.arm,
         EXISTS (SELECT 1 FROM user_daily_stats s WHERE s.user_id = p.user_id
                  AND s.day = p.d0 AND s.voice_seconds > 0) AS company_d0,
         EXISTS (SELECT 1 FROM user_daily_stats s WHERE s.user_id = p.user_id
                  AND s.day BETWEEN p.d0 AND p.d0 + 1 AND s.voice_seconds > 0) AS company_d0_d1,
         EXISTS (SELECT 1 FROM user_activity_days a WHERE a.user_id = p.user_id
                  AND a.day = p.d0 + 1) AS back_next_day,
         EXISTS (SELECT 1 FROM user_activity_days a WHERE a.user_id = p.user_id
                  AND a.day BETWEEN p.d0 + 2 AND p.d0 + 8) AS back_d2_d8
    FROM people p
), long AS (
  SELECT o.arm, m.metric, m.hit
    FROM outcomes o
   CROSS JOIN LATERAL (VALUES
     ('1 company_d0', o.company_d0), ('2 company_d0_d1', o.company_d0_d1),
     ('3 back_next_day', o.back_next_day), ('4 back_d2_d8', o.back_d2_d8)) AS m(metric, hit)
), rates AS (
  SELECT metric,
         count(*) FILTER (WHERE arm = 'test')::numeric    AS n_t,
         count(*) FILTER (WHERE arm = 'control')::numeric AS n_c,
         avg(hit::int) FILTER (WHERE arm = 'test')    AS p_t,
         avg(hit::int) FILTER (WHERE arm = 'control') AS p_c
    FROM long GROUP BY metric
)
SELECT metric, n_t AS test_people, n_c AS control_people,
       round(100 * p_t, 1) AS test_pct, round(100 * p_c, 1) AS control_pct,
       round(100 * (p_t - p_c), 1) AS diff_points,
       round(100 * (p_t - p_c - 1.96 * sqrt(p_t*(1-p_t)/n_t + p_c*(1-p_c)/n_c)), 1) AS ci95_low,
       round(100 * (p_t - p_c + 1.96 * sqrt(p_t*(1-p_t)/n_t + p_c*(1-p_c)/n_c)), 1) AS ci95_high
  FROM rates ORDER BY metric;
COMMIT;
```

The test helped a line if its whole interval is above zero. If the interval
crosses zero the test did not tell, which is not the same as "no difference".
Check `test_people` and `control_people` first: far from half and half means
enrolment is broken and nothing below them can be read.

Everybody enrolled counts in their half, including the few whose room took too
long and who saw today's step.

## How many people it takes

Both halves together, for an 80% chance of seeing a true difference of that size
at the usual 5% error, by where the control half stands:

| True difference | control at 10% | 20% | 30% | 40% | 50% |
|---|---|---|---|---|---|
| 5 points | 1,370 | 2,190 | 2,750 | 3,070 | 3,130 |
| 8 points | 590 | 890 | 1,100 | 1,210 | 1,220 |
| 10 points | 400 | 590 | 710 | 770 | 780 |
| 15 points | 200 | 280 | 330 | 350 | 340 |

Divide by the enrolments a week, then add nine days for the last person's week to
pass. At a hundred a week, ten points takes two months and five points takes
more than half a year. So this can show a big change and cannot show a small
one. Return is a step further from the screen than company is: expect company to
move first, and treat return as supporting evidence unless it moves a lot.

## Taking it out

When it is decided: keep the winner, remove the flag, the losing path and the
two routes, and drop `first_night_test` after the numbers are written down.
