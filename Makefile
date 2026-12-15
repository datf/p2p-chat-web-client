PNPM ?= pnpm

.PHONY: install build test check demo demo-validate demo-test clean

install:
	$(PNPM) install --frozen-lockfile

build:
	$(PNPM) run build

check:
	$(PNPM) run check

test:
	$(PNPM) test

## demo: capture live 3-peer screenshots and assemble GitHub-ready docs/demo.svg
demo: build
	$(PNPM) run demo

demo-validate:
	node scripts/demo/validate-svg.mjs docs/demo.svg

demo-test:
	node scripts/demo/test-transitions.mjs docs/demo.svg

clean:
	rm -rf build dist-singlefile .svelte-kit
