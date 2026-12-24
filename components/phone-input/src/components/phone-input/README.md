# PhoneInput

International phone-number input pairing a country-code dropdown with an as-you-type national number input and emitting E.164 values.

The two read as one field. The closed country control shows the region and dial code ("US +1") and is only as wide as that; the number takes the rest of the line, and a narrow container keeps both on one line. The open list is the platform's own, with full country names and their dial codes, and type-ahead by country name. The country control is still named by the country ("Country: United States, +1"), not by the code.

## Usage

```svelte
<script lang="ts">
  import { PhoneInput } from '@lostgradient/cinder';
  let phone = $state('');
</script>

<PhoneInput id="phone" bind:value={phone} label="Phone number" />
```

## Native forms

With `name`, a submitted form carries these entries. "Unhydrated" is server HTML that no script has hydrated.

| Entry           | Unhydrated          | Mounted                                                  |
| --------------- | ------------------- | -------------------------------------------------------- |
| `name.country`  | The chosen region   | The chosen region                                        |
| `name.national` | The number as typed | The formatted number                                     |
| `name`          | Not sent            | The E.164 value, or empty while the number is incomplete |

A disabled field sends nothing. A country and number entered before hydration are kept. Formatting, the E.164 value and the closed control's "US +1" summary following a new choice need the script, so an unhydrated form is read from `name.country` and `name.national`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-label` | `string` | no | — | Group accessible name when no visible `label` is supplied. |
| `aria-labelledby` | `string` | no | — | Space-separated list of ids that label the group when no `label` is supplied. |
| `class` | `string` | no | — | Extra class names appended to the root element. |
| `countries` | (`"AC"` \| `"AD"` \| `"AE"` \| `"AF"` \| `"AG"` \| `"AI"` \| `"AL"` \| `"AM"` \| `"AO"` \| `"AR"` \| `"AS"` \| `"AT"` \| `"AU"` \| `"AW"` \| `"AX"` \| `"AZ"` \| `"BA"` \| `"BB"` \| `"BD"` \| `"BE"` \| `"BF"` \| `"BG"` \| `"BH"` \| `"BI"` \| `"BJ"` \| `"BL"` \| `"BM"` \| `"BN"` \| `"BO"` \| `"BQ"` \| `"BR"` \| `"BS"` \| `"BT"` \| `"BW"` \| `"BY"` \| `"BZ"` \| `"CA"` \| `"CC"` \| `"CD"` \| `"CF"` \| `"CG"` \| `"CH"` \| `"CI"` \| `"CK"` \| `"CL"` \| `"CM"` \| `"CN"` \| `"CO"` \| `"CR"` \| `"CU"` \| `"CV"` \| `"CW"` \| `"CX"` \| `"CY"` \| `"CZ"` \| `"DE"` \| `"DJ"` \| `"DK"` \| `"DM"` \| `"DO"` \| `"DZ"` \| `"EC"` \| `"EE"` \| `"EG"` \| `"EH"` \| `"ER"` \| `"ES"` \| `"ET"` \| `"FI"` \| `"FJ"` \| `"FK"` \| `"FM"` \| `"FO"` \| `"FR"` \| `"GA"` \| `"GB"` \| `"GD"` \| `"GE"` \| `"GF"` \| `"GG"` \| `"GH"` \| `"GI"` \| `"GL"` \| `"GM"` \| `"GN"` \| `"GP"` \| `"GQ"` \| `"GR"` \| `"GT"` \| `"GU"` \| `"GW"` \| `"GY"` \| `"HK"` \| `"HN"` \| `"HR"` \| `"HT"` \| `"HU"` \| `"ID"` \| `"IE"` \| `"IL"` \| `"IM"` \| `"IN"` \| `"IO"` \| `"IQ"` \| `"IR"` \| `"IS"` \| `"IT"` \| `"JE"` \| `"JM"` \| `"JO"` \| `"JP"` \| `"KE"` \| `"KG"` \| `"KH"` \| `"KI"` \| `"KM"` \| `"KN"` \| `"KP"` \| `"KR"` \| `"KW"` \| `"KY"` \| `"KZ"` \| `"LA"` \| `"LB"` \| `"LC"` \| `"LI"` \| `"LK"` \| `"LR"` \| `"LS"` \| `"LT"` \| `"LU"` \| `"LV"` \| `"LY"` \| `"MA"` \| `"MC"` \| `"MD"` \| `"ME"` \| `"MF"` \| `"MG"` \| `"MH"` \| `"MK"` \| `"ML"` \| `"MM"` \| `"MN"` \| `"MO"` \| `"MP"` \| `"MQ"` \| `"MR"` \| `"MS"` \| `"MT"` \| `"MU"` \| `"MV"` \| `"MW"` \| `"MX"` \| `"MY"` \| `"MZ"` \| `"NA"` \| `"NC"` \| `"NE"` \| `"NF"` \| `"NG"` \| `"NI"` \| `"NL"` \| `"NO"` \| `"NP"` \| `"NR"` \| `"NU"` \| `"NZ"` \| `"OM"` \| `"PA"` \| `"PE"` \| `"PF"` \| `"PG"` \| `"PH"` \| `"PK"` \| `"PL"` \| `"PM"` \| `"PR"` \| `"PS"` \| `"PT"` \| `"PW"` \| `"PY"` \| `"QA"` \| `"RE"` \| `"RO"` \| `"RS"` \| `"RU"` \| `"RW"` \| `"SA"` \| `"SB"` \| `"SC"` \| `"SD"` \| `"SE"` \| `"SG"` \| `"SH"` \| `"SI"` \| `"SJ"` \| `"SK"` \| `"SL"` \| `"SM"` \| `"SN"` \| `"SO"` \| `"SR"` \| `"SS"` \| `"ST"` \| `"SV"` \| `"SX"` \| `"SY"` \| `"SZ"` \| `"TA"` \| `"TC"` \| `"TD"` \| `"TG"` \| `"TH"` \| `"TJ"` \| `"TK"` \| `"TL"` \| `"TM"` \| `"TN"` \| `"TO"` \| `"TR"` \| `"TT"` \| `"TV"` \| `"TW"` \| `"TZ"` \| `"UA"` \| `"UG"` \| `"US"` \| `"UY"` \| `"UZ"` \| `"VA"` \| `"VC"` \| `"VE"` \| `"VG"` \| `"VI"` \| `"VN"` \| `"VU"` \| `"WF"` \| `"WS"` \| `"XK"` \| `"YE"` \| `"YT"` \| `"ZA"` \| `"ZM"` \| `"ZW"`)[] | no | — | Optional allow-list constraining which countries appear in the dropdown. |
| `country` | `"AC"` \| `"AD"` \| `"AE"` \| `"AF"` \| `"AG"` \| `"AI"` \| `"AL"` \| `"AM"` \| `"AO"` \| `"AR"` \| `"AS"` \| `"AT"` \| `"AU"` \| `"AW"` \| `"AX"` \| `"AZ"` \| `"BA"` \| `"BB"` \| `"BD"` \| `"BE"` \| `"BF"` \| `"BG"` \| `"BH"` \| `"BI"` \| `"BJ"` \| `"BL"` \| `"BM"` \| `"BN"` \| `"BO"` \| `"BQ"` \| `"BR"` \| `"BS"` \| `"BT"` \| `"BW"` \| `"BY"` \| `"BZ"` \| `"CA"` \| `"CC"` \| `"CD"` \| `"CF"` \| `"CG"` \| `"CH"` \| `"CI"` \| `"CK"` \| `"CL"` \| `"CM"` \| `"CN"` \| `"CO"` \| `"CR"` \| `"CU"` \| `"CV"` \| `"CW"` \| `"CX"` \| `"CY"` \| `"CZ"` \| `"DE"` \| `"DJ"` \| `"DK"` \| `"DM"` \| `"DO"` \| `"DZ"` \| `"EC"` \| `"EE"` \| `"EG"` \| `"EH"` \| `"ER"` \| `"ES"` \| `"ET"` \| `"FI"` \| `"FJ"` \| `"FK"` \| `"FM"` \| `"FO"` \| `"FR"` \| `"GA"` \| `"GB"` \| `"GD"` \| `"GE"` \| `"GF"` \| `"GG"` \| `"GH"` \| `"GI"` \| `"GL"` \| `"GM"` \| `"GN"` \| `"GP"` \| `"GQ"` \| `"GR"` \| `"GT"` \| `"GU"` \| `"GW"` \| `"GY"` \| `"HK"` \| `"HN"` \| `"HR"` \| `"HT"` \| `"HU"` \| `"ID"` \| `"IE"` \| `"IL"` \| `"IM"` \| `"IN"` \| `"IO"` \| `"IQ"` \| `"IR"` \| `"IS"` \| `"IT"` \| `"JE"` \| `"JM"` \| `"JO"` \| `"JP"` \| `"KE"` \| `"KG"` \| `"KH"` \| `"KI"` \| `"KM"` \| `"KN"` \| `"KP"` \| `"KR"` \| `"KW"` \| `"KY"` \| `"KZ"` \| `"LA"` \| `"LB"` \| `"LC"` \| `"LI"` \| `"LK"` \| `"LR"` \| `"LS"` \| `"LT"` \| `"LU"` \| `"LV"` \| `"LY"` \| `"MA"` \| `"MC"` \| `"MD"` \| `"ME"` \| `"MF"` \| `"MG"` \| `"MH"` \| `"MK"` \| `"ML"` \| `"MM"` \| `"MN"` \| `"MO"` \| `"MP"` \| `"MQ"` \| `"MR"` \| `"MS"` \| `"MT"` \| `"MU"` \| `"MV"` \| `"MW"` \| `"MX"` \| `"MY"` \| `"MZ"` \| `"NA"` \| `"NC"` \| `"NE"` \| `"NF"` \| `"NG"` \| `"NI"` \| `"NL"` \| `"NO"` \| `"NP"` \| `"NR"` \| `"NU"` \| `"NZ"` \| `"OM"` \| `"PA"` \| `"PE"` \| `"PF"` \| `"PG"` \| `"PH"` \| `"PK"` \| `"PL"` \| `"PM"` \| `"PR"` \| `"PS"` \| `"PT"` \| `"PW"` \| `"PY"` \| `"QA"` \| `"RE"` \| `"RO"` \| `"RS"` \| `"RU"` \| `"RW"` \| `"SA"` \| `"SB"` \| `"SC"` \| `"SD"` \| `"SE"` \| `"SG"` \| `"SH"` \| `"SI"` \| `"SJ"` \| `"SK"` \| `"SL"` \| `"SM"` \| `"SN"` \| `"SO"` \| `"SR"` \| `"SS"` \| `"ST"` \| `"SV"` \| `"SX"` \| `"SY"` \| `"SZ"` \| `"TA"` \| `"TC"` \| `"TD"` \| `"TG"` \| `"TH"` \| `"TJ"` \| `"TK"` \| `"TL"` \| `"TM"` \| `"TN"` \| `"TO"` \| `"TR"` \| `"TT"` \| `"TV"` \| `"TW"` \| `"TZ"` \| `"UA"` \| `"UG"` \| `"US"` \| `"UY"` \| `"UZ"` \| `"VA"` \| `"VC"` \| `"VE"` \| `"VG"` \| `"VI"` \| `"VN"` \| `"VU"` \| `"WF"` \| `"WS"` \| `"XK"` \| `"YE"` \| `"YT"` \| `"ZA"` \| `"ZM"` \| `"ZW"` | no | — | Bindable selected country. Defaults to `'US'`. |
| `description` | `string` | no | — | Optional description text rendered below the controls. |
| `disabled` | `boolean` | no | — | Disable every control and the hidden input. |
| `error` | `string` | no | — | Optional error message; sets `aria-invalid="true"` on the inputs. |
| `id` | `string` | yes | — | Stable id used as the national input id and as the id-prefix for the dropdown. |
| `label` | `string` | no | — | Visible group label rendered above the controls. |
| `labelVisible` | `boolean` | no | `true` | Whether the `label` is visibly rendered. Set `false` to visually hide it while keeping it programmatically associated. |
| `locale` | `string` | no | — | BCP-47 locale used to resolve `Intl.DisplayNames`. Defaults to the nearest LocaleProvider locale, then `navigator.language` after mount and `'en-US'` during SSR. |
| `name` | `string` | no | — | Form-control name. Submits `name.country` and `name.national`, and the E.164 value as `name` once mounted. |
| `required` | `boolean` | no | — | Mark the group as required for assistive technology. |
| `value` | `string` | no | — | Bindable E.164 value. Defaults to an empty string. |
| `onValueChange` | `(opaque)` | no | — | Fires only for user-initiated committed value changes (editing the national number, switching the country). Never fires for external value or country synchronization. The detail object carries the E.164 string on `detail.value`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
