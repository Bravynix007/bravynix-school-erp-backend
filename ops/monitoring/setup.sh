#!/usr/bin/env bash
# Creates the production alerts that docs/OPERATIONS.md describes. Run it in Cloud Shell, signed in as an owner of the
# project. It only adds: what already exists under the same name is left as it is, so it is safe to run again.
#
#   bash ops/monitoring/setup.sh you@example.com
#
# PROJECT, REGION, DB_INSTANCE and API_HOST may be set to override the production values below.
set -euo pipefail

EMAIL=${1:?usage: bash ops/monitoring/setup.sh <email address for the alerts>}
PROJECT=${PROJECT:-bravynix-school-erp}
REGION=${REGION:-asia-south1}
DB_INSTANCE=${DB_INSTANCE:-school-erp-db}
# The log-based metric that counts the worker's hourly "Sweep done" line.
SWEEP_METRIC=erp_worker_sweeps

export CLOUDSDK_CORE_PROJECT="$PROJECT" CLOUDSDK_CORE_DISABLE_PROMPTS=1

gcloud services enable monitoring.googleapis.com logging.googleapis.com

API_HOST=${API_HOST:-$(gcloud run services describe api --region="$REGION" --format='value(status.url)')}
API_HOST=${API_HOST#https://}

CHANNEL=$(gcloud beta monitoring channels list --filter="labels.email_address=\"$EMAIL\"" --format='value(name)' --verbosity=error |
  sed -n 1p)
if [[ -z $CHANNEL ]]; then
  CHANNEL=$(gcloud beta monitoring channels create --display-name='ERP alerts' --type=email \
    --channel-labels="email_address=$EMAIL" --format='value(name)')
fi

if ! gcloud logging metrics describe "$SWEEP_METRIC" >/dev/null 2>&1; then
  gcloud logging metrics create "$SWEEP_METRIC" --description="The worker's hourly sweeps" \
    --log-filter="resource.type=\"cloud_run_worker_pool\" AND jsonPayload.msg=\"Sweep done\""
fi

uptime_name="ERP API ready ($API_HOST)"
find_uptime() {
  gcloud monitoring uptime list-configs --filter="displayName=\"$uptime_name\"" --format='value(name)' --verbosity=error | sed -n 1p
}
UPTIME=$(find_uptime)
if [[ -z $UPTIME ]]; then
  gcloud monitoring uptime create "$uptime_name" --resource-type=uptime-url \
    --resource-labels="host=$API_HOST,project_id=$PROJECT" --protocol=https --validate-ssl=true \
    --path=/health/ready --period=1 --timeout=10
  UPTIME=$(find_uptime)
fi
CHECK_ID=${UPTIME##*/}
[[ -n $CHECK_ID ]] || { echo "The uptime check was not found after it was created." >&2; exit 1; }

# policy <display name> <what to do> <condition as JSON> [<more of the alert strategy as JSON>]
policy() {
  local name=$1 todo=$2 condition=$3 strategy=${4:-} file
  if [[ -n $(gcloud monitoring policies list --filter="displayName=\"$name\"" --format='value(name)' --verbosity=error | sed -n 1p) ]]; then
    echo "Already there: $name"
    return
  fi
  file=$(mktemp)
  cat >"$file" <<JSON
{
  "displayName": "$name",
  "documentation": { "content": "$todo See docs/OPERATIONS.md in the backend repository.", "mimeType": "text/markdown" },
  "combiner": "OR",
  "conditions": [$condition],
  "alertStrategy": { "autoClose": "86400s"$strategy }
}
JSON
  gcloud monitoring policies create --policy-from-file="$file" --notification-channels="$CHANNEL"
  rm -f "$file"
}

policy "ERP API is down ($API_HOST)" \
  "The API or its database does not answer /health/ready from more than one region." \
  "{
    \"displayName\": \"Uptime check failing\",
    \"conditionThreshold\": {
      \"filter\": \"metric.type=\\\"monitoring.googleapis.com/uptime_check/check_passed\\\" AND metric.labels.check_id=\\\"$CHECK_ID\\\" AND resource.type=\\\"uptime_url\\\"\",
      \"aggregations\": [{
        \"alignmentPeriod\": \"1200s\",
        \"perSeriesAligner\": \"ALIGN_NEXT_OLDER\",
        \"crossSeriesReducer\": \"REDUCE_COUNT_FALSE\",
        \"groupByFields\": [\"resource.label.host\"]
      }],
      \"comparison\": \"COMPARISON_GT\",
      \"thresholdValue\": 1,
      \"duration\": \"60s\"
    }
  }"

requests='run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"'
failed="sum(increase($requests,response_code_class=\\\"5xx\\\"}[5m]))"
policy "ERP API errors" \
  "More than 2 in 100 requests, and at least 5, ended in a server error over 5 minutes." \
  "{
    \"displayName\": \"5xx share above 2%\",
    \"conditionPrometheusQueryLanguage\": {
      \"query\": \"$failed / sum(increase($requests}[5m])) > 0.02 and $failed >= 5\",
      \"duration\": \"0s\",
      \"evaluationInterval\": \"60s\"
    }
  }"

policy "ERP worker has not swept for 2 hours" \
  "The background worker has stopped, or its hourly sweep no longer finishes." \
  "{
    \"displayName\": \"No finished sweep for 2 hours\",
    \"conditionPrometheusQueryLanguage\": {
      \"query\": \"absent_over_time(logging_googleapis_com:user_$SWEEP_METRIC{monitored_resource=\\\"cloud_run_worker_pool\\\"}[2h])\",
      \"duration\": \"0s\",
      \"evaluationInterval\": \"300s\",
      \"disableMetricValidation\": true
    }
  }"

policy "ERP worker logged an error" \
  "A sweep step, a job or a reminder run failed in the background worker." \
  "{
    \"displayName\": \"Error line from the worker\",
    \"conditionMatchedLog\": {
      \"filter\": \"resource.type=\\\"cloud_run_worker_pool\\\" AND jsonPayload.level>=50\"
    }
  }" \
  ', "notificationRateLimit": { "period": "3600s" }'

# database <display name> <what to do> <metric> <threshold> <how long> <aligner> [<reducer over the databases>]
database() {
  local reducer=""
  [[ -z ${7:-} ]] || reducer=", \"crossSeriesReducer\": \"$7\", \"groupByFields\": [\"resource.label.database_id\"]"
  policy "$1 ($DB_INSTANCE)" "$2" "{
    \"displayName\": \"$1\",
    \"conditionThreshold\": {
      \"filter\": \"metric.type=\\\"cloudsql.googleapis.com/database/$3\\\" AND resource.type=\\\"cloudsql_database\\\" AND resource.labels.database_id=\\\"$PROJECT:$DB_INSTANCE\\\"\",
      \"aggregations\": [{ \"alignmentPeriod\": \"300s\", \"perSeriesAligner\": \"$6\"$reducer }],
      \"comparison\": \"COMPARISON_GT\",
      \"thresholdValue\": $4,
      \"duration\": \"$5\"
    }
  }"
}

database "ERP database CPU" "The database CPU has been above 80% for 15 minutes." \
  cpu/utilization 0.8 900s ALIGN_MEAN
database "ERP database storage" "Less than 20% of the database's storage is free." \
  disk/utilization 0.8 300s ALIGN_MEAN
# db-custom-1-3840 allows 100 connections; change the number with the database size.
database "ERP database connections" "More than 80 database connections are open, of the 100 allowed." \
  postgresql/num_backends 80 300s ALIGN_MAX REDUCE_SUM

echo "Alerts are set up for $EMAIL."
