## Beat Scheduling (Periodic Tasks)

### Code-Defined Schedule

```python
# config/settings/base.py
from celery.schedules import crontab

CELERY_BEAT_SCHEDULE = {
    'cleanup-expired-sessions': {
        'task': 'users.cleanup_expired_sessions',
        'schedule': crontab(hour=2, minute=0),   # 2am daily
    },
    'sync-inventory': {
        'task': 'products.sync_inventory',
        'schedule': 60.0,                         # every 60 seconds
    },
    'weekly-digest': {
        'task': 'notifications.send_weekly_digest',
        'schedule': crontab(day_of_week='monday', hour=8, minute=0),
    },
}
```

### Database-Defined Schedule (via django-celery-beat)

```python
# Manage periodic tasks from Django admin or code
from django_celery_beat.models import PeriodicTask, CrontabSchedule
import json

schedule, _ = CrontabSchedule.objects.get_or_create(
    hour='*/6', minute='0',
    timezone='UTC',
)

PeriodicTask.objects.update_or_create(
    name='Sync inventory every 6 hours',
    defaults={
        'crontab': schedule,
        'task': 'products.sync_inventory',
        'args': json.dumps([]),
        'enabled': True,
    }
)
```

Run only one scheduler for a given schedule to avoid duplicate publications, but this
does not prevent execution overlap: periodic tasks may overlap. Atomically claim an
active-run lease with an owner and expiry or recovery path; a unique schedule row
alone does not serialize executions. Keep the task idempotent if the lease expires.

## Canvas: Chaining and Grouping Tasks

```python
from celery import chain, group, chord

# Chain: run tasks sequentially, passing results
pipeline = chain(
    fetch_data.s(source_id),
    transform_data.s(),          # receives fetch_data result as first arg
    load_to_warehouse.s(),
)
pipeline.delay()

# Group: run tasks in parallel
parallel = group(
    send_welcome_email.s(user_id)
    for user_id in new_user_ids
)
parallel.delay()

# Chord: parallel tasks + callback when all complete
result = chord(
    group(process_chunk.s(chunk) for chunk in data_chunks),
    aggregate_results.s(),       # called with list of chunk results
)
result.delay()
```

## Failure Monitoring

```python
# apps/core/tasks.py
from celery.signals import task_failure

@task_failure.connect
def on_task_failure(sender, task_id, exception, args, kwargs, traceback, einfo, **kw):
    """Log all task failures to Sentry / alerting."""
    import sentry_sdk
    with sentry_sdk.new_scope() as scope:
        scope.set_context('celery', {
            'task': sender.name,
            'task_id': task_id,
            'args': args,
            'kwargs': kwargs,
        })
        sentry_sdk.capture_exception(exception)
```

Returning after recording a final error makes Celery record `SUCCESS`; persist and
re-raise instead. Broker dead-letter queues are not Django model error logs.

## Testing Celery Tasks

### Unit Testing (No Broker)

```python
# tests/test_tasks.py
import pytest
from unittest.mock import patch, MagicMock
from apps.notifications.tasks import send_welcome_email

class TestSendWelcomeEmail:

    @pytest.mark.django_db
    def test_sends_email_to_existing_user(self, user):
        with patch('apps.notifications.services.EmailService') as mock_email:
            send_welcome_email(user.pk)
            mock_email.send_welcome.assert_called_once_with(user)

    @pytest.mark.django_db
    def test_skips_missing_user_gracefully(self):
        """Should not raise when user is deleted between enqueue and execute."""
        send_welcome_email(99999)  # Non-existent user — must not raise
```

### Django Integration Path with Eager Mode

Eager mode is a worker emulation, not a worker integration test. Use it to verify
that a Django request selects the expected task and arguments, but do not use it as
evidence for serialization, routing, acknowledgement, retry, or worker-loss behavior.
It also does not prove post-commit dispatch: under `django_db` the test transaction
never commits, so a view that publishes with `delay_on_commit()` runs nothing unless
the request is wrapped in `django_capture_on_commit_callbacks(execute=True)`.

```python
# config/settings/test.py
CELERY_TASK_ALWAYS_EAGER = True      # Run tasks synchronously in tests
CELERY_TASK_EAGER_PROPAGATES = True  # Re-raise exceptions from tasks

# tests/test_integration.py
@pytest.mark.django_db
def test_registration_triggers_welcome_email(client, django_capture_on_commit_callbacks):
    with patch('apps.notifications.services.EmailService') as mock_email:
        with django_capture_on_commit_callbacks(execute=True):
            response = client.post('/api/users/', {
                'email': 'new@example.com',
                'password': 'strongpass123',
            })

    assert response.status_code == 201
    mock_email.send_welcome.assert_called_once()
```

### Worker Integration with a Real Broker

Use Celery's `celery_worker` pytest fixture with a real broker and result backend for
the delivery boundary. Cover serialization, routing, retry behavior, and any
acknowledgement or redelivery options the application enables. Keep this suite
separate from fast unit tests so a passing eager-mode test is never mistaken for
worker evidence.

### Testing Retries

```python
from celery.exceptions import Retry

@pytest.mark.django_db
def test_task_retries_on_connection_error():
    with patch('apps.crm.services.CRMClient.sync') as mock_sync:
        mock_sync.side_effect = ConnectionError('timeout')

        # autoretry_for turns the eager failure into celery.exceptions.Retry
        with pytest.raises(Retry):
            sync_contact_to_crm.apply(args=[1], throw=True)

        assert mock_sync.call_count == 1  # First attempt only when eager
```

## Monitoring

```bash
# Inspect active workers and queues
celery -A config inspect active
celery -A config inspect stats
celery -A config inspect reserved

# Check queue lengths (Redis)
redis-cli llen celery

# Flower: web-based real-time monitor
pip install flower
celery -A config flower --port=5555
```
