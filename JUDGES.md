# Testing Counterplay

Counterplay turns a Confluence design page into a review you can run. A checker plays every ordering of timeouts, retries, lost messages and crashes the design allows, shows the shortest execution that breaks it, proves when a service cannot know enough to choose correctly, and then attacks the fix.

Every verdict below comes from that checker, never from an AI model. The numbers are what you should see; if you see something else, that is a bug we want to hear about.

## Before you start

- A site with **Confluence and Jira**, and a site admin to install the app from the link in the submission. Open the link, choose your site, tick **Jira** as well, then click **Install**: one step covers both, and takes about a minute. Confluence is the app's required product; Jira adds tests saved on Jira issues and the issue panel.
- The first time you open Counterplay, Forge may ask you to allow access: click **Allow access**. Every call runs as you, so this is the app asking for your permission, not an error.
- Nothing else to configure. The sample page goes to your personal space, or else to the first space you can write to. The app asks for a Jira project the first time you save a test there. **If the project list is empty, the site has no Jira project yet:** create one in Jira, then reopen the review. Pick a simple project with a standard issue type, because a project with mandatory custom fields can refuse the new issue (the test is still saved in Confluence).
- The Jira panel shows for people who can edit the issue.
- Rovo is optional: every check and every result is also a button in the review; only drafting cards from a page's text needs the agent.

## The journey (about 5 minutes)

**1. Load the sample.** In Confluence: **Apps → Counterplay → Load the sample design**, then **Open the sample review**.
It creates one page, "Payment retry design (Counterplay sample)", in your personal space, with the review stored against it. Nothing is created in Jira.
You should see: **Violated**, 2 actors, up to 1 fault, 8 ticks, **52 states explored**; both requirements, "At most one charge" and "The order is charged by the deadline", read Violated.

**2. Press play** on "At most one charge". The execution stops at **step 6** and asks: **On timeout: retry or stop?** The sentences it rests on are highlighted in the page text beside the review.

**3. Choose Retry (or Stop).** Either way you get **No correct choice exists**: two histories the checkout service cannot tell apart, side by side. Retry breaks "At most one charge"; Stop breaks "The order is charged by the deadline".

**4. Save the failing execution as a test.** Back on the review, **Save as test** on "At most one charge", and choose **A new Jira issue** (pick a project and an issue type). The test reads **Still failing**, and the Jira issue has the steps of the execution in its description and a link back to the page.

**5. Fix the design.** The page's "Proposed fix" paragraph comes with **5 proposed cards**. Click **Review the proposed cards**, then **Confirm all** (the button reads "Confirm all 5 proposed cards"). The design still reads Violated, now over **94 states**: the fix needs a decision.
Ask **Is there any correct choice?** You should see **A correct choice exists**: when the order phase is waiting and one request was sent, choose **Retry**. **Adopt this rule**, then **Adopt and save**: the design reads **Holds** over **76 states**, with its bounds, and the test you saved reads **Guarded**.

**6. Break my fix.** The checker changes the world one thing at a time and checks each changed design in full. You should see **Your fix breaks**: with **Key retention (ticks) is 2 instead of 99**, "At most one charge" fails in **9 steps**. Every change it tried is listed with Held or Breaks it.

**7. Try your own change.** Edit any card in **Cards**: make the checkout service read whether the charge exists, add a guard, a message or a requirement. The checker answers your design, not ours.

**8. See it in Jira.** Open the issue from step 4. Under the issue title, click the **apps button**, then **Counterplay regressions** (Jira adds an app's panel to an issue with that one click). The panel shows the test, **Guarded**, and the design's verdict. If your change in step 7 is still saved, the test reads what your design does now: Guarded, Failing or Unknown, with the reason.

## Optional: the agent

This needs Rovo on the site. The **Counterplay design reviewer** agent runs the same checker through its actions and restates what the checker returns; it never gives a verdict of its own. Ask it on the design page: its actions work on the page you are on.

1. Open the sample page, "Payment retry design (Counterplay sample)": **Open design page** on the home page right after loading the sample, or find it in your personal space. Open Rovo chat there and choose **Counterplay design reviewer**.
2. Click the starter **Check this design and show me the shortest failure.** You should see **HOLDS** within the bounds, over **76 states**, so there is no failing execution to show.
3. Click **Is there any correct choice for this design's decision?** You should see that a correct choice exists: **retry** when the order phase is waiting and one request was sent (the agent words it as "retry when Order phase is waiting and Requests sent is 1").
4. Click **Our saved test is guarded. What assumption could still break the fix?** You should see **BROKEN**: Key retention (ticks) is 2 instead of 99, "At most one charge" fails in **9 steps**, and of the **10 changes** it tried, **2 break**.

These answers are for the design as it stands after step 5. If your step-7 change is still saved, the answers follow your design instead.

## Optional: from an outside AI client (MCP)

Counterplay also exposes its six read actions (check, find a correct choice, break the fix, explain an execution, list tests, list reviews) to AI clients outside Atlassian. Drafting cards (the one write) and reading a page's text are not exposed. The tools are off until a site admin turns them on.

1. A site admin turns the tools on: **Atlassian Administration** → **Apps** → **Sites** → your site → **Connected apps** → **Counterplay** → **Details** → **Tools** → **Enable tools**.
2. Add the server to an MCP client. The endpoint is `https://mcp.atlassian.com/forge/1de1f525-6b08-47c5-a905-c5bd63fbc44a` (Forge builds it from the app id); if the Tools page shows a server URL, you can copy it from there. In Claude Code: `claude mcp add --transport http counterplay https://mcp.atlassian.com/forge/1de1f525-6b08-47c5-a905-c5bd63fbc44a`, then run `/mcp` and sign in with your Atlassian account. The client should list six tools, and no `draft-cards`.
3. After step 5 of the journey (the design holds), ask: "Run list-reviews, then break-fix on the sample page."

You should see the sample page in the list, then **Broken**: Key retention (ticks) is 2 instead of 99, "At most one charge" fails in **9 steps** with the page sentence each step rests on, and of the **10 changes** it tried, **2 break**.

## If something looks wrong

- **No "A new Jira issue" option in the save dialog** (it says "Jira is not available here, so the test stays in Confluence"): the app is most likely installed in Confluence only. Open the installation link again and install it in Jira on the same site, then reopen the review.

## Things worth knowing

- **Unknown is never a pass.** When a check reaches its limit (states or time) the answer is Unknown, with the reason, and a deep check on the server can go further.
- **Holds is bounded.** It means: no execution within the stated actors, faults and ticks breaks a requirement. The review always shows those bounds.
- **Nothing is written without a click.** Proposed cards stay drafts until you confirm them; a Jira issue is created only from the save dialog.
- **Remove the sample** on the Counterplay home page deletes exactly what loading it created, including the Jira issue from step 4, and lists it first.
- In Rovo chat, the **Counterplay design reviewer** agent can list your reviews, run the checker and explain an execution; it only restates what the checker found.

## Measured on our demo site

17 Dec 2026, three timed passes on a freshly loaded sample, driven by browser automation (each step waits a few seconds before the next click, so a person is usually faster):

| Pass | Load the sample → Jira issue created (step 4) | Load the sample → Break my fix result (step 6) |
|---|---|---|
| 1 | 149 s | not timed (paused to inspect a result) |
| 2 | 81 s | 201 s |
| 3 | 70 s | 129 s |

Every pass showed the numbers above. The Jira panel (step 8) takes about 10 s the first time it opens (measured on 3.10.0, 18 Dec), with a loading outline meanwhile; the byline chip on the sample page first reads "Counterplay" and names the verdict a few seconds later.
