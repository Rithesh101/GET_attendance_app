-- Keep the database constraints aligned with the verified WebAuthn metadata accepted by
-- device_server_store_registration. Platform authenticators may report either a
-- single-device credential or a backup-eligible multi-device passkey.
alter table device_private.employee_devices
  drop constraint if exists employee_devices_device_type_check,
  drop constraint if exists employee_devices_backup_eligible_check,
  drop constraint if exists employee_devices_backed_up_check;

alter table device_private.employee_devices
  add constraint employee_devices_device_type_check
    check (device_type in ('singleDevice', 'multiDevice')),
  add constraint employee_devices_backup_eligible_check
    check (
      (device_type = 'singleDevice' and backup_eligible = false)
      or (device_type = 'multiDevice' and backup_eligible = true)
    ),
  add constraint employee_devices_backed_up_check
    check (backed_up = false or backup_eligible = true);

comment on constraint employee_devices_device_type_check on device_private.employee_devices
  is 'Accepts verified single-device and backup-eligible multi-device WebAuthn credentials.';
