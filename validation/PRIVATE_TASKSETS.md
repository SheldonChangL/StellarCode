# Private task sets

The benchmark task sets for private repositories are not published. They name files, symbols and internal design of those repositories, and a published holdout set can no longer be used for blind evaluation.

Removed from this repository (the results, plans and reports that cite them stay):

- `v0.5.6/jetchat-admin/`, `v0.5.6/nestmind/`, `v0.5.6/reefmori/`
- `v0.5.9/tasksets/`
- `v0.6/tasksets/`
- `v0.7/tasksets/`
- `followup/tasksets/`

The maintainer keeps them in a local folder with the same layout. To rerun a campaign, point the run scripts at it:

```bash
TASKSETS_DIR=/path/to/private-tasksets HOLDOUT_DIR=/path/to/holdout-checkouts validation/v0.7/run-holdout.sh <repo> <stage> ...
```

Each set still carries its `TASKSET.sha256`, which the scripts check before running, so a rerun uses the same frozen tasks as the published results. Earlier commits of this repository still contain the files; history was not rewritten.
