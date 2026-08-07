.PHONY: deploy test clean status deploy-local clean-local

deploy:
	./scripts/deploy.sh

test:
	./scripts/test.sh

clean:
	./scripts/clean.sh

deploy-local:
	./scripts/deploy-local.sh

clean-local:
	./scripts/clean-local.sh

status:
	@kubectl get pods -n kong
	@echo
	@kubectl get pods -n demo
	@echo
	@kubectl get svc kong-kong-proxy -n kong
