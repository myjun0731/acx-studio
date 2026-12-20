# Django Migrations

## Django (Python)

### Workflow

```bash
# Generate migration from model changes
python manage.py makemigrations

# Apply migrations
python manage.py migrate

# Show migration status
python manage.py showmigrations

# Generate empty migration for custom SQL
python manage.py makemigrations --empty app_name -n description
```

### Data Migration

```python
from django.db import migrations, transaction

def backfill_display_names(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    batch_size = 5000
    last_pk = 0
    # Advance by primary key: re-querying display_name="" never ends for rows whose username is ""
    while True:
        batch = list(
            User.objects.filter(pk__gt=last_pk, display_name="").order_by("pk")[:batch_size]
        )
        if not batch:
            break
        for user in batch:
            user.display_name = user.username
        with transaction.atomic():  # each batch commits on its own
            User.objects.bulk_update(batch, ["display_name"])
        last_pk = batch[-1].pk

def reverse_backfill(apps, schema_editor):
    pass  # Data migration, no reverse needed

class Migration(migrations.Migration):
    # Django otherwise wraps the whole migration (RunPython included) in one transaction
    # on PostgreSQL, so the batches would not commit separately
    atomic = False

    dependencies = [("accounts", "0015_add_display_name")]

    operations = [
        migrations.RunPython(backfill_display_names, reverse_backfill),
    ]
```

### SeparateDatabaseAndState

Remove a column from the Django model without dropping it from the database immediately:

```python
class Migration(migrations.Migration):
    operations = [
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.RemoveField(model_name="user", name="legacy_field"),
            ],
            database_operations=[],  # Don't touch the DB yet
        ),
    ]
```
