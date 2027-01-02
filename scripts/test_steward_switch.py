"""The files that have to change together when a second steward is listed."""
import copy
import datetime as dt
import json
from pathlib import Path
import unittest
from governance import evaluate
from ruleset_drift import project

ROOT = Path(__file__).parent.parent
# Each of these says that there is one steward. Update the phrase here if you reword the sentence.
ONE_STEWARD = {'GOVERNANCE.md': 'One steward is listed', 'CONTRIBUTING.md': 'Right now one steward is listed',
               'docs/faq.md': 'Right now there is one steward', 'STEWARDSHIP.md': 'One person does, for now'}


def text(path):
    return (ROOT / path).read_text()


def bootstrap(steady):
    """The steady ruleset with its three review settings off."""
    rules = copy.deepcopy(steady)
    next(r for r in rules['rules'] if r['type'] == 'pull_request')['parameters'].update(
        required_approving_review_count=0, require_code_owner_review=False, require_last_push_approval=False)
    return rules


def unfinished(count, ruleset, steady, owners, docs):
    """Files that don't fit the number of listed stewards."""
    out = []
    if ruleset != (steady if count >= 2 else bootstrap(steady)):
        out.append('.github/rulesets/main.json')
    active = [line.strip() for line in owners.splitlines() if line.strip() and not line.startswith('#')]
    if count >= 2 and active != ['* @irl-commons/stewards']:
        out.append('.github/CODEOWNERS')
    return out + [path for path, phrase in ONE_STEWARD.items()
                  if (phrase in ' '.join(docs[path].split())) != (count == 1)]


class StewardSwitchTests(unittest.TestCase):
    def setUp(self):
        self.steady = json.loads(text('.github/rulesets/main.steady.json'))

    def test_committed_files_fit_the_number_of_stewards(self):
        count = sum(bool(s['github']) for s in json.loads(text('stewards.json'))['stewards'])
        ruleset = json.loads(text('.github/rulesets/main.json'))
        docs = {path: text(path) for path in ONE_STEWARD}
        self.assertEqual(unfinished(count, ruleset, self.steady, text('.github/CODEOWNERS'), docs), [],
                         'These files do not fit the number of stewards in stewards.json. See .github/rulesets/README.md.')

    def test_half_finished_switch_names_every_missing_file(self):
        before, after = dict(ONE_STEWARD), dict.fromkeys(ONE_STEWARD, 'Two stewards are listed.')
        old, placeholder, team = bootstrap(self.steady), '# * @irl-commons/PLACEHOLDER\n', '* @irl-commons/stewards\n'
        self.assertEqual(unfinished(1, old, self.steady, placeholder, before), [])
        self.assertEqual(unfinished(2, old, self.steady, placeholder, before),
                         ['.github/rulesets/main.json', '.github/CODEOWNERS', *ONE_STEWARD])
        self.assertEqual(unfinished(2, self.steady, self.steady, team, after), [])
        # Going back to one steward needs the same files, except CODEOWNERS.
        self.assertEqual(unfinished(1, self.steady, self.steady, team, after), ['.github/rulesets/main.json', *ONE_STEWARD])

    def test_only_the_steady_ruleset_opens_the_gate(self):
        f = json.loads(text('scripts/fixtures/governance.json'))
        f['config']['stewards'] = f['config']['stewards'][:2]
        for ruleset, state in [(self.steady, 'success'), (bootstrap(self.steady), 'failure')]:
            result = evaluate(f['config'], f['pr'], f['reviews'], ['data/words.json'], f['events'], [], [],
                              dt.datetime.now(dt.timezone.utc), ruleset['rules'])
            self.assertEqual(result['state'], state, result['summary'])

    def test_drift_watch_notices_when_the_live_rules_were_not_switched(self):
        wanted = {**self.steady, 'rules': sorted(self.steady['rules'], key=lambda r: r['type'])}
        self.assertEqual(project({**self.steady, 'id': 1}, wanted), wanted)
        self.assertNotEqual(project({**bootstrap(self.steady), 'id': 1}, wanted), wanted)


if __name__ == '__main__':
    unittest.main()
