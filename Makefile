test:
	bun run test:all

mutation:
	bun run mutation

# Вимірювання (ADR 015, specs/performance.md, розд. 9): Makefile лише викликає bun run.
LEVEL ?= M
SEED ?= 42
SCENARIO ?= typical
ROUTE ?= GET /expenses
RUN ?= $(SCENARIO)-$(LEVEL)
POOLS ?= perf/results/pools/perf-$(LEVEL)-$(SEED).db.pools.json

seed:
	bun run perf:seed --level $(LEVEL) --seed $(SEED) --volume spendwise-perf

load:
	bun run perf:load --scenario $(SCENARIO) --url $(URL) --run $(RUN) --pools $(POOLS) --route "$(ROUTE)"

local-load:
	bun run perf:local-load --scenario $(SCENARIO) --level $(LEVEL) --seed $(SEED) --route "$(ROUTE)" --run $(RUN)

profile:
	bun run perf:profile --level $(LEVEL) --seed $(SEED) --route "$(ROUTE)"

db-analysis:
	bun run perf:db-analysis --volume spendwise-perf --db perf/perf-$(LEVEL)-$(SEED).db

lighthouse:
	bun run perf:lighthouse --url $(URL)

.PHONY: test mutation seed load local-load profile db-analysis lighthouse
