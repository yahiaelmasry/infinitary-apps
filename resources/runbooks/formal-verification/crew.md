# Formal verification

A rule that must hold in every case - who may do what, which order events may come in, what two sides of an exchange may assume, that reading gives back what was written, that amounts add up, that an order is consistent - is checked by machine across cases, not by a few examples.
Before your first edit, decide from the user's words and the project's own documents whether your change makes or changes such a rule.
When it does not, say so in one report line opening with "Formal verification:", add to your change story's sections {"id": "formal-verification-none", "data": {"reason": "<the same reason>"}}, and do nothing more.
When it does, open the formal-verification skill and follow it:
1. Write each rule as one plain sentence before you write its check, from the user's words and the project's documents, never from the code.
2. Check it against the project's real code with the strongest method the skill names for the project's language.
3. Show the check failing once against code that breaks the rule, then restore the code.
4. Add to your change story's sections {"id": "formal-verification", "data": {"rules": [...]}}, one entry per rule: rule; method property with cases, seed and eachCase (what each generated case varied), bounded or spec with bound, or proof; breaks, each bug you added on purpose that made the check fail; unknown, each point the check did not reach; and where they apply, conditions, fixed (each bug the check found in your change, which you fixed) and test (the committed check's path), as `sections/rules.schema.json` in this runbook's folder gives them. The merge card draws them under the label Formal verification. Say the same in your report, each line opening with "Formal verification:".

Say proved only for a machine-checked proof of the real code for all inputs; a sampled or bounded check says what it tried.
Never weaken a rule to make its check pass: a rule the code breaks is a defect to fix or a question for the user.
This runbook being on is the standing ask for these checks under Testing rules.
A property test's generated inputs are its fixture, built from the shapes real data takes, and it runs with a fixed seed, so it is a deterministic check.
The project's own rule on tests wins.
