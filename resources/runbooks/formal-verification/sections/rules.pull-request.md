**{{title}}** · {{>count}}

{{#rules}}* **{{>label}}** ({{>covered}}{{#fixed.length}} · found and fixed {{fixed.length}} {{#fixed.length=1}}bug{{/fixed.length=1}}{{^fixed.length=1}}bugs{{/fixed.length=1}}{{/fixed.length}}): {{rule}}
{{#conditions}}  - {{.}}
{{/conditions}}  - {{#method=proof}}Proved{{/method=proof}}{{^method=proof}}Found{{/method=proof}}: {{>found}}
{{#eachCase}}  - Each case: {{eachCase}}
{{/eachCase}}{{#breaks}}  - Caught a bug added on purpose to test the check: {{.}}
{{/breaks}}{{#breakCheck}}  - The check failed against code broken on purpose to test it: {{breakCheck}}
{{/breakCheck}}{{#fixed}}  - Found in this change and fixed: {{.}}
{{/fixed}}{{#test}}  - Kept in: {{test}}
{{/test}}{{#method=property}}  - Seed: {{seed}}
{{/method=property}}{{#unknown}}  - **Not checked:** {{.}}
{{/unknown}}{{#unchecked}}  - **Not checked:** {{unchecked}}
{{/unchecked}}{{/rules}}
