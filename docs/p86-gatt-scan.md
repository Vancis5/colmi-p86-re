# Colmi P86 nRF Connect GATT Scan

Recorded: 2026-12-28 04:37 AM  
Device: `P86`  
MAC: `<P86_MAC>`  
Bond state: `NOT BONDED`

## Device Information (`0x180A`)
- `0x2A25` Serial Number: `<SERIAL>`
- `0x2A26` Firmware Revision: `JLQFNLQZ1.9`
- `0x2A28` Software Revision: `MOY-8H92-2.0.2`
- `0x2A29` Manufacturer: `MOYOUNG-V2`

## Raw Scan Log

```text
nRF Connect scan (4:37 AM)
Device: P86
MAC: <P86_MAC>
Bond state: NOT BONDED

Service 0x1800: Generic Access (primary)
  0x2A00 Device Name: READ, WRITE

Service 0x1801: Generic Attribute (primary)
  0x2A05 Service Changed: INDICATE
    Descriptor 0x2902

Service 0x180D: Heart Rate (primary)
  0x2A37 Heart Rate Measurement: NOTIFY
    Descriptor 0x2902
  0x2A38 Body Sensor Location: READ

Service 0x180F: Battery Service (primary)
  0x2A19 Battery Level: NOTIFY, READ
    Value: 100%
    Descriptor 0x2902: Notifications enabled

Service 0x180A: Device Information (primary)
  0x2A25 Serial Number String: READ
  0x2A26 Firmware Revision String: READ
  0x2A28 Software Revision String: READ
  0x2A29 Manufacturer Name String: READ

Service 0xFEEA: Unknown (primary)
  0xFEE1: NOTIFY, READ
    Descriptor 0x2902
  0xFEE2: WRITE NO RESPONSE
  0xFEE3: NOTIFY
    Value: FE-EA-20-05-64
    Descriptor 0x2902: Notifications enabled
  0xFEE4: READ
  0xFEE5: WRITE NO RESPONSE
  0xFEE6: WRITE NO RESPONSE

Service 0xFEE7: Unknown (primary)
  0xFEC9: READ
  0xFEA1: NOTIFY, READ
    Descriptor 0x2902

Service 0x190E: Unknown (primary)
  0x0004: WRITE NO RESPONSE
  0x0003: NOTIFY
    Descriptor 0x2902

Service 0xAE00: Unknown (primary)
  0xAE01: WRITE NO RESPONSE
  0xAE02: NOTIFY
    Descriptor 0x2902

0x2A25 Serial Number:     <SERIAL>
0x2A26 Firmware Revision: JLQFNLQZ1.9
0x2A28 Software Revision: MOY-8H92-2.0.2
0x2A29 Manufacturer:      MOYOUNG-V2
```
