# Automatically publish A Note for Moms

After activation, GitHub checks MailerLite for sent editions of *A Note for Moms* every hour at 23 minutes past. The check runs on GitHub even when Lizi's laptop is closed. Each new note uses the existing website template, Lizi's wording and the date printed on the letter when present, or the campaign send date otherwise. The shared template adds her signature. Newsletter delivery is still handled in MailerLite.

## Activate once

1. In MailerLite, create an API token for this sync with access to read sent campaigns. Copy the token directly to GitHub. [MailerLite API authentication](https://developers.mailerlite.com/docs/#authentication)
2. In the repository's **Settings → Secrets and variables → Actions**, create a repository secret named `MAILERLITE_API_TOKEN`. [Open Actions secrets](https://github.com/matsha05/justamom/settings/secrets/actions)
3. Put the sync workflow and its scripts on the repository's `main` branch. GitHub Actions must be enabled and able to push note commits to `main`. The existing Vercel Git integration should continue deploying that branch for **www.lizishaw.com**.
4. In **Actions → Publish sent newsletter notes → Run workflow**, choose `main`. Check the result under **Verify published notes on the public website**. The first check includes editions sent on or after November 1, 2026. [Open the workflow](https://github.com/matsha05/justamom/actions/workflows/sync-notes.yml)

## What happens after each send

The importer looks for completed campaigns branded *A Note for Moms* from Lizi's newsletter address. It creates one note per eligible campaign and checks for previously imported editions. The note uses the same archive, styling and signature as other website notes. Email-only postscripts and mailing-list boilerplate are omitted.

GitHub runs the site tests and builds the site before pushing new files. The commit records Lizi as the note author and GitHub Actions as the committer. GitHub uses the repository's temporary workflow token to push. The public check compares titles, dates, article text and signatures, then looks for the notes in the archive and sitemap. If Lizi and the job push at the same time, GitHub rejects an outdated push. The next check uses the latest branch.

An edition that needs a content decision appears in the run log. Other eligible editions can still publish. If a deployment takes longer than five minutes or the live content differs, the run reports a failure and the next check rechecks the public pages. GitHub's Actions notification settings control failure emails. Choose **Notify me only for failed workflows** if you want to hear only when a run needs attention. [Manage GitHub notifications](https://github.com/settings/notifications)

To pause future checks, open the workflow's menu and choose **Disable workflow**. To resume, choose **Enable workflow** and **Run workflow**. GitHub can also disable scheduled workflows after 60 days without activity in a public repository. Use the same controls to restart checks after a long break. [GitHub scheduled workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
