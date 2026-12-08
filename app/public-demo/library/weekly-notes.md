# Week of Nov 7

Sample notes for the Inhouse demo. The numbers are made up.

## What went well

- Orders were up **6%** on the week before, with Friday the best day (207 orders).
- The "Fall layers" ad push started on Wednesday and orders rose each day after it.

## To watch

1. Trail Shell Jacket, size M: 3 returns on Monday. Customers say the sleeves run short.
2. Refund requests reached 6 on Friday, the most this week.

| Product | Units | Refunds |
| --- | ---: | ---: |
| Trail Shell Jacket | 64 | 5 |
| Summit Fleece | 88 | 3 |
| Ridge 30L Pack | 41 | 2 |

The size guide is on [the help pages](https://northlineoutdoor.com/sizes). The carrier's notes are in [the full report](https://reports.example.test/week-45).

```sql
select day, count(*) as orders
from orders
where week = '2026-W45'
group by day
```
