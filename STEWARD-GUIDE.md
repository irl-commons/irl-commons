# Steward guide (draft)

Stewards check that changes to IRL Commons have a public source. This page says what that means in practice and how to join. The rules are in [GOVERNANCE.md](GOVERNANCE.md). If the two differ, GOVERNANCE.md counts. See [who looks after IRL Commons](STEWARDSHIP.md) and [the list of stewards](https://github.com/irl-commons/irl-commons/blob/main/stewards.json).

## What you do

- **Review changes when you have time.** There are no fixed hours and no schedule. It is unpaid.
- **Expect more while there are only two stewards.** Nobody can approve their own change, so everything one of you changes waits for the other. That includes scripts, workflows and releases.
- **Help with issue forms.** Check the source, then add the `make-pr` label, and a bot opens the pull request. [CONTRIBUTING.md](CONTRIBUTING.md#how-a-form-becomes-a-change) has the steps.
- **Say when you have a tie** to a product, and leave that review to someone else.

You don't have to write code or know every app. If you don't understand a change, ask until you do.

## Review a data change in five minutes

That's enough for one or two entries. Bigger changes take longer.

1. **Open the source.** It should be the maker's own page, the standard or the platform's help.
2. **Find each changed claim on it.** If one isn't there, ask the author for a source, or to take the claim out.
3. **Check the date.** `checked_on` is the day someone read the page.
4. **Read the text.** It should be neutral and in the author's own words, with no ranking, no affiliate link, no price and nothing private.
5. **Look for ties.** Does the author work for the maker or a direct competitor, own it or get paid by it? Do you? Then someone without a tie has to approve.
6. **Approve the latest commit** if `validate` is green in the list of checks. To approve, open **Files changed**, click **Submit review** (on some pages it's called **Review changes**), choose **Approve** and submit. A comment like "looks good" doesn't count. `governance` turns green once the approvals are in. A new push needs a new approval.
7. **Merge** once both are green and all comments are resolved. An author with a tie may not merge, so you do it.

- **You pushed a fix yourself, or finished a form draft?** Then another steward has to approve. From two stewards on, GitHub doesn't count the approval of whoever pushed last. While there are only two of you, don't push to the other one's pull request, because then nobody is left to approve it. Write a comment instead. If it already happened, the author has to push another change, and then you approve.
- **GitHub says the branch is out of date?** It only merges a branch that has the latest `main`. Ask the author to click **Update branch** (on a form draft, ask the steward who finished it), then approve again. If you click it yourself, GitHub may count you as the one who pushed last.
- **No checks running on someone's first pull request?** GitHub waits for your OK. Look at the changed files first, then start them.
- **Not sure, or out of time?** Write down what you checked and leave the rest to someone else.

[CONTRIBUTING.md](CONTRIBUTING.md#special-cases) has the special cases, such as features behind a login.

Changes to the rules, the schema, scripts or workflows take longer. They stay open for seven days and can need a second approval. The [table in GOVERNANCE.md](GOVERNANCE.md#who-reviews-what) has the numbers.

**A release waits for you?** Check that the version in the tag has its entry in the [changelog](docs/CHANGELOG.md). Then open the run from the notification, click **Review deployments**, choose `npm-release` and click **Approve and deploy**.

## How decisions are made

- **Facts:** the source decides, not a vote. If you only have a question, write a comment. **Request changes** holds back a data change too, until you approve it or someone dismisses your review.
- **Rules:** a steward can block a change to the rules. Choose **Request changes** in your review, name the written rule it breaks and suggest a fix. A comment alone doesn't block.
- **A block counts for 14 days,** and two thirds of the stewards without a tie can override it sooner. It doesn't go away by itself: someone writes down the outcome and dismisses the review.
- **Ending a block doesn't replace an approval,** and nobody can approve their own change. So with two or three stewards, a rule change by one of them needs a yes from all the others. Without it, the rule stays as it is.
- **Anything else** is settled in the review.

## Ties to products

A tie is work, payment or ownership. Payment includes sponsorship, affiliate income and equipment you were given to keep. Having a tie is fine as long as everyone can see it.

- **Before you are listed,** name the products you work for, own or are paid by, and their direct competitors. All of it goes into `stewards.json`, where anyone can read it.
- **In every pull request,** say whether you have a tie, even if it is already listed.
- **With a tie,** you can send evidence, comment and open pull requests. You can't approve or merge entries of that maker or of a direct competitor.
- **Only two stewards, and you have the tie?** Then nobody can approve the other one's change to that product. You open the pull request, and the other one checks, approves and merges it.
- **When your ties change,** update `stewards.json`, including the competitors.

The automatic check only knows what is listed in `stewards.json`. It can miss a competitor, and if you filled in a form yourself, it takes the bot for the author. In both cases, leave the approval to someone else.

All of this counts for the founder too, once a second steward is listed. Until then nobody else can approve, so the founder merges changes to IRL Commons' own entries too and names the tie in the pull request.

## From one steward to three

| Stewards listed | What changes |
|---|---|
| One | No approval is needed and there is no seven-day wait. The one steward merges their own changes, even with a tie, and names it in the pull request. Every change stays public. |
| Two | A data change needs one independent approval. A rule change needs one as well, and seven days. A release needs the OK of the one who didn't start it. |
| Three | A rule change needs two approvals. Prices are possible if the three stewards come from three different companies, and the GitHub and npm organisations each have three owners, also from different companies. |

**No prices before that.** They change often and steer what people buy. With three stewards from three companies, no single company can shape them. Until then, don't merge a price or a discount, even with a good source. An entry may still say that something is free, paid or a subscription.

## How to join

1. **Try it first.** Send a change, confirm an entry or comment on a review. [CONTRIBUTING.md](CONTRIBUTING.md#how-to-send-it) says how, with or without a GitHub account.
2. **Say yes yourself.** Tell a listed steward or write to hello@irlcommons.org. Nobody is listed without agreeing to it.
3. **Name your ties,** as above.
4. **Turn on two-factor login** for your GitHub account. An organisation owner then invites you, and once you accept, you have write access.
5. **Review your own listing.** A pull request adds you to `stewards.json`, and you approve it to show that you agree. From the third steward on, it also needs the approvals of a rule change and stays open for seven days: one approval for the third steward, two after that. For the second steward, several files change together: see [the list](.github/rulesets/README.md#adding-the-second-steward).

Being a steward doesn't make you an owner. Owners run the GitHub and npm accounts.

## Stepping back

You can stop at any time and don't have to say why. A pull request takes you out of `stewards.json`, and then an owner removes your access. It is a rule change, so it needs its approvals and stays open for seven days. With two or three stewards, the others don't have enough without you. So please open it yourself or approve it, and stay reachable until it is merged. [More files](.github/rulesets/README.md#going-back-to-one-steward) change back with it.

After 90 days without a commit, review or reply, the others may give 14 days' public notice and hand over your tasks and access.
