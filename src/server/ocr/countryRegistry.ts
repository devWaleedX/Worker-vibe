import type { CountryResolutionResult, IsoCountryEntry } from './types.ts';

/**
 * Complete officially assigned ISO-3166-1 country & territory catalog (249 entries).
 * Each entry provides canonical alpha-2 (`iso2`), alpha-3 (`iso3`), official short name,
 * and unambiguous recognized aliases for strict country canonicalization.
 */
export const ISO_3166_1_COUNTRIES: readonly IsoCountryEntry[] = [
  { iso2: 'AF', iso3: 'AFG', name: 'Afghanistan', aliases: ['Islamic Republic of Afghanistan'] },
  { iso2: 'AX', iso3: 'ALA', name: 'Aland Islands', aliases: ['Åland Islands', 'Aland'] },
  { iso2: 'AL', iso3: 'ALB', name: 'Albania', aliases: ['Republic of Albania'] },
  { iso2: 'DZ', iso3: 'DZA', name: 'Algeria', aliases: ['Peoples Democratic Republic of Algeria'] },
  { iso2: 'AS', iso3: 'ASM', name: 'American Samoa', aliases: [] },
  { iso2: 'AD', iso3: 'AND', name: 'Andorra', aliases: ['Principality of Andorra'] },
  { iso2: 'AO', iso3: 'AGO', name: 'Angola', aliases: ['Republic of Angola'] },
  { iso2: 'AI', iso3: 'AIA', name: 'Anguilla', aliases: [] },
  { iso2: 'AQ', iso3: 'ATA', name: 'Antarctica', aliases: [] },
  { iso2: 'AG', iso3: 'ATG', name: 'Antigua and Barbuda', aliases: [] },
  { iso2: 'AR', iso3: 'ARG', name: 'Argentina', aliases: ['Argentine Republic'] },
  { iso2: 'AM', iso3: 'ARM', name: 'Armenia', aliases: ['Republic of Armenia'] },
  { iso2: 'AW', iso3: 'ABW', name: 'Aruba', aliases: [] },
  { iso2: 'AU', iso3: 'AUS', name: 'Australia', aliases: ['Commonwealth of Australia'] },
  { iso2: 'AT', iso3: 'AUT', name: 'Austria', aliases: ['Republic of Austria', 'Osterreich', 'Österreich'] },
  { iso2: 'AZ', iso3: 'AZE', name: 'Azerbaijan', aliases: ['Republic of Azerbaijan'] },
  { iso2: 'BS', iso3: 'BHS', name: 'Bahamas', aliases: ['The Bahamas', 'Commonwealth of the Bahamas'] },
  { iso2: 'BH', iso3: 'BHR', name: 'Bahrain', aliases: ['Kingdom of Bahrain'] },
  { iso2: 'BD', iso3: 'BGD', name: 'Bangladesh', aliases: ['Peoples Republic of Bangladesh'] },
  { iso2: 'BB', iso3: 'BRB', name: 'Barbados', aliases: [] },
  { iso2: 'BY', iso3: 'BLR', name: 'Belarus', aliases: ['Republic of Belarus'] },
  { iso2: 'BE', iso3: 'BEL', name: 'Belgium', aliases: ['Kingdom of Belgium', 'Belgie', 'Belgique'] },
  { iso2: 'BZ', iso3: 'BLZ', name: 'Belize', aliases: [] },
  { iso2: 'BJ', iso3: 'BEN', name: 'Benin', aliases: ['Republic of Benin'] },
  { iso2: 'BM', iso3: 'BMU', name: 'Bermuda', aliases: [] },
  { iso2: 'BT', iso3: 'BTN', name: 'Bhutan', aliases: ['Kingdom of Bhutan'] },
  { iso2: 'BO', iso3: 'BOL', name: 'Bolivia', aliases: ['Plurinational State of Bolivia'] },
  { iso2: 'BQ', iso3: 'BES', name: 'Bonaire Sint Eustatius and Saba', aliases: ['Caribbean Netherlands'] },
  { iso2: 'BA', iso3: 'BIH', name: 'Bosnia and Herzegovina', aliases: ['Bosnia'] },
  { iso2: 'BW', iso3: 'BWA', name: 'Botswana', aliases: ['Republic of Botswana'] },
  { iso2: 'BV', iso3: 'BVT', name: 'Bouvet Island', aliases: [] },
  { iso2: 'BR', iso3: 'BRA', name: 'Brazil', aliases: ['Brasil', 'Federative Republic of Brazil'] },
  { iso2: 'IO', iso3: 'IOT', name: 'British Indian Ocean Territory', aliases: [] },
  { iso2: 'BN', iso3: 'BRN', name: 'Brunei Darussalam', aliases: ['Brunei'] },
  { iso2: 'BG', iso3: 'BGR', name: 'Bulgaria', aliases: ['Republic of Bulgaria'] },
  { iso2: 'BF', iso3: 'BFA', name: 'Burkina Faso', aliases: [] },
  { iso2: 'BI', iso3: 'BDI', name: 'Burundi', aliases: ['Republic of Burundi'] },
  { iso2: 'CV', iso3: 'CPV', name: 'Cabo Verde', aliases: ['Cape Verde'] },
  { iso2: 'KH', iso3: 'KHM', name: 'Cambodia', aliases: ['Kingdom of Cambodia'] },
  { iso2: 'CM', iso3: 'CMR', name: 'Cameroon', aliases: ['Republic of Cameroon'] },
  { iso2: 'CA', iso3: 'CAN', name: 'Canada', aliases: [] },
  { iso2: 'KY', iso3: 'CYM', name: 'Cayman Islands', aliases: [] },
  { iso2: 'CF', iso3: 'CAF', name: 'Central African Republic', aliases: [] },
  { iso2: 'TD', iso3: 'TCD', name: 'Chad', aliases: ['Republic of Chad'] },
  { iso2: 'CL', iso3: 'CHL', name: 'Chile', aliases: ['Republic of Chile'] },
  { iso2: 'CN', iso3: 'CHN', name: 'China', aliases: ['Peoples Republic of China', 'PRC'] },
  { iso2: 'CX', iso3: 'CXR', name: 'Christmas Island', aliases: [] },
  { iso2: 'CC', iso3: 'CCK', name: 'Cocos Keeling Islands', aliases: ['Cocos Islands'] },
  { iso2: 'CO', iso3: 'COL', name: 'Colombia', aliases: ['Republic of Colombia'] },
  { iso2: 'KM', iso3: 'COM', name: 'Comoros', aliases: ['Union of the Comoros'] },
  { iso2: 'CG', iso3: 'COG', name: 'Republic of the Congo', aliases: ['Congo Republic', 'Congo Brazzaville'] },
  { iso2: 'CD', iso3: 'COD', name: 'Democratic Republic of the Congo', aliases: ['DR Congo', 'DRC', 'Congo Kinshasa'] },
  { iso2: 'CK', iso3: 'COK', name: 'Cook Islands', aliases: [] },
  { iso2: 'CR', iso3: 'CRI', name: 'Costa Rica', aliases: ['Republic of Costa Rica'] },
  { iso2: 'CI', iso3: 'CIV', name: 'Cote dIvoire', aliases: ['Ivory Coast', "Côte d'Ivoire"] },
  { iso2: 'HR', iso3: 'HRV', name: 'Croatia', aliases: ['Republic of Croatia', 'Hrvatska'] },
  { iso2: 'CU', iso3: 'CUB', name: 'Cuba', aliases: ['Republic of Cuba'] },
  { iso2: 'CW', iso3: 'CUW', name: 'Curacao', aliases: ['Curaçao'] },
  { iso2: 'CY', iso3: 'CYP', name: 'Cyprus', aliases: ['Republic of Cyprus'] },
  { iso2: 'CZ', iso3: 'CZE', name: 'Czechia', aliases: ['Czech Republic'] },
  { iso2: 'DK', iso3: 'DNK', name: 'Denmark', aliases: ['Kingdom of Denmark', 'Danmark'] },
  { iso2: 'DJ', iso3: 'DJI', name: 'Djibouti', aliases: ['Republic of Djibouti'] },
  { iso2: 'DM', iso3: 'DMA', name: 'Dominica', aliases: ['Commonwealth of Dominica'] },
  { iso2: 'DO', iso3: 'DOM', name: 'Dominican Republic', aliases: [] },
  { iso2: 'EC', iso3: 'ECU', name: 'Ecuador', aliases: ['Republic of Ecuador'] },
  { iso2: 'EG', iso3: 'EGY', name: 'Egypt', aliases: ['Arab Republic of Egypt'] },
  { iso2: 'SV', iso3: 'SLV', name: 'El Salvador', aliases: ['Republic of El Salvador'] },
  { iso2: 'GQ', iso3: 'GNQ', name: 'Equatorial Guinea', aliases: [] },
  { iso2: 'ER', iso3: 'ERI', name: 'Eritrea', aliases: ['State of Eritrea'] },
  { iso2: 'EE', iso3: 'EST', name: 'Estonia', aliases: ['Republic of Estonia', 'Eesti'] },
  { iso2: 'SZ', iso3: 'SWZ', name: 'Eswatini', aliases: ['Swaziland', 'Kingdom of Eswatini'] },
  { iso2: 'ET', iso3: 'ETH', name: 'Ethiopia', aliases: ['Federal Democratic Republic of Ethiopia'] },
  { iso2: 'FK', iso3: 'FLK', name: 'Falkland Islands', aliases: ['Malvinas'] },
  { iso2: 'FO', iso3: 'FRO', name: 'Faroe Islands', aliases: [] },
  { iso2: 'FJ', iso3: 'FJI', name: 'Fiji', aliases: ['Republic of Fiji'] },
  { iso2: 'FI', iso3: 'FIN', name: 'Finland', aliases: ['Republic of Finland', 'Suomi'] },
  { iso2: 'FR', iso3: 'FRA', name: 'France', aliases: ['French Republic', 'Republique Francaise'] },
  { iso2: 'GF', iso3: 'GUF', name: 'French Guiana', aliases: [] },
  { iso2: 'PF', iso3: 'PYF', name: 'French Polynesia', aliases: [] },
  { iso2: 'TF', iso3: 'ATF', name: 'French Southern Territories', aliases: [] },
  { iso2: 'GA', iso3: 'GAB', name: 'Gabon', aliases: ['Gabonese Republic'] },
  { iso2: 'GM', iso3: 'GMB', name: 'Gambia', aliases: ['The Gambia', 'Republic of the Gambia'] },
  { iso2: 'GE', iso3: 'GEO', name: 'Georgia', aliases: [] },
  { iso2: 'DE', iso3: 'DEU', name: 'Germany', aliases: ['Deutschland', 'Federal Republic of Germany', 'Bundesrepublik Deutschland'] },
  { iso2: 'GH', iso3: 'GHA', name: 'Ghana', aliases: ['Republic of Ghana'] },
  { iso2: 'GI', iso3: 'GIB', name: 'Gibraltar', aliases: [] },
  { iso2: 'GR', iso3: 'GRC', name: 'Greece', aliases: ['Hellenic Republic', 'Hellas'] },
  { iso2: 'GL', iso3: 'GRL', name: 'Greenland', aliases: [] },
  { iso2: 'GD', iso3: 'GRD', name: 'Grenada', aliases: [] },
  { iso2: 'GP', iso3: 'GLP', name: 'Guadeloupe', aliases: [] },
  { iso2: 'GU', iso3: 'GUM', name: 'Guam', aliases: [] },
  { iso2: 'GT', iso3: 'GTM', name: 'Guatemala', aliases: ['Republic of Guatemala'] },
  { iso2: 'GG', iso3: 'GGY', name: 'Guernsey', aliases: [] },
  { iso2: 'GN', iso3: 'GIN', name: 'Guinea', aliases: ['Republic of Guinea'] },
  { iso2: 'GW', iso3: 'GNB', name: 'Guinea-Bissau', aliases: ['Guinea Bissau', 'Republic of Guinea-Bissau'] },
  { iso2: 'GY', iso3: 'GUY', name: 'Guyana', aliases: ['Cooperative Republic of Guyana'] },
  { iso2: 'HT', iso3: 'HTI', name: 'Haiti', aliases: ['Republic of Haiti'] },
  { iso2: 'HM', iso3: 'HMD', name: 'Heard Island and McDonald Islands', aliases: [] },
  { iso2: 'VA', iso3: 'VAT', name: 'Holy See', aliases: ['Vatican City', 'Vatican'] },
  { iso2: 'HN', iso3: 'HND', name: 'Honduras', aliases: ['Republic of Honduras'] },
  { iso2: 'HK', iso3: 'HKG', name: 'Hong Kong', aliases: ['Hong Kong SAR'] },
  { iso2: 'HU', iso3: 'HUN', name: 'Hungary', aliases: ['Magyarorszag'] },
  { iso2: 'IS', iso3: 'ISL', name: 'Iceland', aliases: ['Republic of Iceland'] },
  { iso2: 'IN', iso3: 'IND', name: 'India', aliases: ['Republic of India', 'Bharat'] },
  { iso2: 'ID', iso3: 'IDN', name: 'Indonesia', aliases: ['Republic of Indonesia', 'Republik Indonesia'] },
  { iso2: 'IR', iso3: 'IRN', name: 'Iran', aliases: ['Islamic Republic of Iran'] },
  { iso2: 'IQ', iso3: 'IRQ', name: 'Iraq', aliases: ['Republic of Iraq'] },
  { iso2: 'IE', iso3: 'IRL', name: 'Ireland', aliases: ['Republic of Ireland', 'Eire'] },
  { iso2: 'IM', iso3: 'IMN', name: 'Isle of Man', aliases: [] },
  { iso2: 'IL', iso3: 'ISR', name: 'Israel', aliases: ['State of Israel'] },
  { iso2: 'IT', iso3: 'ITA', name: 'Italy', aliases: ['Italia', 'Italian Republic'] },
  { iso2: 'JM', iso3: 'JAM', name: 'Jamaica', aliases: [] },
  { iso2: 'JP', iso3: 'JPN', name: 'Japan', aliases: ['Nippon'] },
  { iso2: 'JE', iso3: 'JEY', name: 'Jersey', aliases: [] },
  { iso2: 'JO', iso3: 'JOR', name: 'Jordan', aliases: ['Hashemite Kingdom of Jordan'] },
  { iso2: 'KZ', iso3: 'KAZ', name: 'Kazakhstan', aliases: ['Republic of Kazakhstan'] },
  { iso2: 'KE', iso3: 'KEN', name: 'Kenya', aliases: ['Republic of Kenya'] },
  { iso2: 'KI', iso3: 'KIR', name: 'Kiribati', aliases: ['Republic of Kiribati'] },
  { iso2: 'KP', iso3: 'PRK', name: 'North Korea', aliases: ['Democratic Peoples Republic of Korea', 'DPRK'] },
  { iso2: 'KR', iso3: 'KOR', name: 'South Korea', aliases: ['Republic of Korea', 'ROK'] },
  { iso2: 'KW', iso3: 'KWT', name: 'Kuwait', aliases: ['State of Kuwait'] },
  { iso2: 'KG', iso3: 'KGZ', name: 'Kyrgyzstan', aliases: ['Kyrgyz Republic'] },
  { iso2: 'LA', iso3: 'LAO', name: 'Laos', aliases: ['Lao Peoples Democratic Republic', 'Lao PDR'] },
  { iso2: 'LV', iso3: 'LVA', name: 'Latvia', aliases: ['Republic of Latvia'] },
  { iso2: 'LB', iso3: 'LBN', name: 'Lebanon', aliases: ['Lebanese Republic'] },
  { iso2: 'LS', iso3: 'LSO', name: 'Lesotho', aliases: ['Kingdom of Lesotho'] },
  { iso2: 'LR', iso3: 'LBR', name: 'Liberia', aliases: ['Republic of Liberia'] },
  { iso2: 'LY', iso3: 'LBY', name: 'Libya', aliases: ['State of Libya'] },
  { iso2: 'LI', iso3: 'LIE', name: 'Liechtenstein', aliases: ['Principality of Liechtenstein'] },
  { iso2: 'LT', iso3: 'LTU', name: 'Lithuania', aliases: ['Republic of Lithuania'] },
  { iso2: 'LU', iso3: 'LUX', name: 'Luxembourg', aliases: ['Grand Duchy of Luxembourg'] },
  { iso2: 'MO', iso3: 'MAC', name: 'Macao', aliases: ['Macau', 'Macao SAR'] },
  { iso2: 'MG', iso3: 'MDG', name: 'Madagascar', aliases: ['Republic of Madagascar'] },
  { iso2: 'MW', iso3: 'MWI', name: 'Malawi', aliases: ['Republic of Malawi'] },
  { iso2: 'MY', iso3: 'MYS', name: 'Malaysia', aliases: [] },
  { iso2: 'MV', iso3: 'MDV', name: 'Maldives', aliases: ['Republic of Maldives'] },
  { iso2: 'ML', iso3: 'MLI', name: 'Mali', aliases: ['Republic of Mali'] },
  { iso2: 'MT', iso3: 'MLT', name: 'Malta', aliases: ['Republic of Malta'] },
  { iso2: 'MH', iso3: 'MHL', name: 'Marshall Islands', aliases: [] },
  { iso2: 'MQ', iso3: 'MTQ', name: 'Martinique', aliases: [] },
  { iso2: 'MR', iso3: 'MRT', name: 'Mauritania', aliases: ['Islamic Republic of Mauritania'] },
  { iso2: 'MU', iso3: 'MUS', name: 'Mauritius', aliases: ['Republic of Mauritius'] },
  { iso2: 'YT', iso3: 'MYT', name: 'Mayotte', aliases: [] },
  { iso2: 'MX', iso3: 'MEX', name: 'Mexico', aliases: ['United Mexican States'] },
  { iso2: 'FM', iso3: 'FSM', name: 'Micronesia', aliases: ['Federated States of Micronesia'] },
  { iso2: 'MD', iso3: 'MDA', name: 'Moldova', aliases: ['Republic of Moldova'] },
  { iso2: 'MC', iso3: 'MCO', name: 'Monaco', aliases: ['Principality of Monaco'] },
  { iso2: 'MN', iso3: 'MNG', name: 'Mongolia', aliases: [] },
  { iso2: 'ME', iso3: 'MNE', name: 'Montenegro', aliases: [] },
  { iso2: 'MS', iso3: 'MSR', name: 'Montserrat', aliases: [] },
  { iso2: 'MA', iso3: 'MAR', name: 'Morocco', aliases: ['Kingdom of Morocco', 'Maroc'] },
  { iso2: 'MZ', iso3: 'MOZ', name: 'Mozambique', aliases: ['Republic of Mozambique'] },
  { iso2: 'MM', iso3: 'MMR', name: 'Myanmar', aliases: ['Burma', 'Republic of the Union of Myanmar'] },
  { iso2: 'NA', iso3: 'NAM', name: 'Namibia', aliases: ['Republic of Namibia'] },
  { iso2: 'NR', iso3: 'NRU', name: 'Nauru', aliases: ['Republic of Nauru'] },
  { iso2: 'NP', iso3: 'NPL', name: 'Nepal', aliases: ['Federal Democratic Republic of Nepal'] },
  { iso2: 'NL', iso3: 'NLD', name: 'Netherlands', aliases: ['Holland', 'Kingdom of the Netherlands', 'Nederland'] },
  { iso2: 'NC', iso3: 'NCL', name: 'New Caledonia', aliases: [] },
  { iso2: 'NZ', iso3: 'NZL', name: 'New Zealand', aliases: ['Aotearoa'] },
  { iso2: 'NI', iso3: 'NIC', name: 'Nicaragua', aliases: ['Republic of Nicaragua'] },
  { iso2: 'NE', iso3: 'NER', name: 'Niger', aliases: ['Republic of the Niger'] },
  { iso2: 'NG', iso3: 'NGA', name: 'Nigeria', aliases: ['Federal Republic of Nigeria'] },
  { iso2: 'NU', iso3: 'NIU', name: 'Niue', aliases: [] },
  { iso2: 'NF', iso3: 'NFK', name: 'Norfolk Island', aliases: [] },
  { iso2: 'MK', iso3: 'MKD', name: 'North Macedonia', aliases: ['Republic of North Macedonia', 'Macedonia'] },
  { iso2: 'MP', iso3: 'MNP', name: 'Northern Mariana Islands', aliases: [] },
  { iso2: 'NO', iso3: 'NOR', name: 'Norway', aliases: ['Kingdom of Norway', 'Norge'] },
  { iso2: 'OM', iso3: 'OMN', name: 'Oman', aliases: ['Sultanate of Oman'] },
  { iso2: 'PK', iso3: 'PAK', name: 'Pakistan', aliases: ['Islamic Republic of Pakistan'] },
  { iso2: 'PW', iso3: 'PLW', name: 'Palau', aliases: ['Republic of Palau'] },
  { iso2: 'PS', iso3: 'PSE', name: 'Palestine', aliases: ['State of Palestine', 'Palestinian Territory'] },
  { iso2: 'PA', iso3: 'PAN', name: 'Panama', aliases: ['Republic of Panama'] },
  { iso2: 'PG', iso3: 'PNG', name: 'Papua New Guinea', aliases: [] },
  { iso2: 'PY', iso3: 'PRY', name: 'Paraguay', aliases: ['Republic of Paraguay'] },
  { iso2: 'PE', iso3: 'PER', name: 'Peru', aliases: ['Republic of Peru'] },
  { iso2: 'PH', iso3: 'PHL', name: 'Philippines', aliases: ['Republic of the Philippines'] },
  { iso2: 'PN', iso3: 'PCN', name: 'Pitcairn', aliases: ['Pitcairn Islands'] },
  { iso2: 'PL', iso3: 'POL', name: 'Poland', aliases: ['Republic of Poland', 'Polska'] },
  { iso2: 'PT', iso3: 'PRT', name: 'Portugal', aliases: ['Portuguese Republic'] },
  { iso2: 'PR', iso3: 'PRI', name: 'Puerto Rico', aliases: [] },
  { iso2: 'QA', iso3: 'QAT', name: 'Qatar', aliases: ['State of Qatar'] },
  { iso2: 'RE', iso3: 'REU', name: 'Reunion', aliases: ['Réunion'] },
  { iso2: 'RO', iso3: 'ROU', name: 'Romania', aliases: [] },
  { iso2: 'RU', iso3: 'RUS', name: 'Russia', aliases: ['Russian Federation'] },
  { iso2: 'RW', iso3: 'RWA', name: 'Rwanda', aliases: ['Republic of Rwanda'] },
  { iso2: 'BL', iso3: 'BLM', name: 'Saint Barthelemy', aliases: ['Saint Barthélemy'] },
  { iso2: 'SH', iso3: 'SHN', name: 'Saint Helena', aliases: ['Saint Helena Ascension and Tristan da Cunha'] },
  { iso2: 'KN', iso3: 'KNA', name: 'Saint Kitts and Nevis', aliases: [] },
  { iso2: 'LC', iso3: 'LCA', name: 'Saint Lucia', aliases: [] },
  { iso2: 'MF', iso3: 'MAF', name: 'Saint Martin French part', aliases: ['Saint Martin France', 'Collectivity of Saint Martin'] },
  { iso2: 'PM', iso3: 'SPM', name: 'Saint Pierre and Miquelon', aliases: [] },
  { iso2: 'VC', iso3: 'VCT', name: 'Saint Vincent and the Grenadines', aliases: [] },
  { iso2: 'WS', iso3: 'WSM', name: 'Samoa', aliases: ['Independent State of Samoa'] },
  { iso2: 'SM', iso3: 'SMR', name: 'San Marino', aliases: ['Republic of San Marino'] },
  { iso2: 'ST', iso3: 'STP', name: 'Sao Tome and Principe', aliases: ['São Tomé and Príncipe'] },
  { iso2: 'SA', iso3: 'SAU', name: 'Saudi Arabia', aliases: ['Kingdom of Saudi Arabia', 'KSA'] },
  { iso2: 'SN', iso3: 'SEN', name: 'Senegal', aliases: ['Republic of Senegal'] },
  { iso2: 'RS', iso3: 'SRB', name: 'Serbia', aliases: ['Republic of Serbia', 'Srbija'] },
  { iso2: 'SC', iso3: 'SYC', name: 'Seychelles', aliases: ['Republic of Seychelles'] },
  { iso2: 'SL', iso3: 'SLE', name: 'Sierra Leone', aliases: ['Republic of Sierra Leone'] },
  { iso2: 'SG', iso3: 'SGP', name: 'Singapore', aliases: ['Republic of Singapore'] },
  { iso2: 'SX', iso3: 'SXM', name: 'Sint Maarten Dutch part', aliases: ['Sint Maarten', 'Sint Maarten Netherlands'] },
  { iso2: 'SK', iso3: 'SVK', name: 'Slovakia', aliases: ['Slovak Republic'] },
  { iso2: 'SI', iso3: 'SVN', name: 'Slovenia', aliases: ['Republic of Slovenia'] },
  { iso2: 'SB', iso3: 'SLB', name: 'Solomon Islands', aliases: [] },
  { iso2: 'SO', iso3: 'SOM', name: 'Somalia', aliases: ['Federal Republic of Somalia'] },
  { iso2: 'ZA', iso3: 'ZAF', name: 'South Africa', aliases: ['Republic of South Africa', 'RSA'] },
  { iso2: 'GS', iso3: 'SGS', name: 'South Georgia and the South Sandwich Islands', aliases: [] },
  { iso2: 'SS', iso3: 'SSD', name: 'South Sudan', aliases: ['Republic of South Sudan'] },
  { iso2: 'ES', iso3: 'ESP', name: 'Spain', aliases: ['Kingdom of Spain', 'Espana', 'España'] },
  { iso2: 'LK', iso3: 'LKA', name: 'Sri Lanka', aliases: ['Democratic Socialist Republic of Sri Lanka'] },
  { iso2: 'SD', iso3: 'SDN', name: 'Sudan', aliases: ['Republic of the Sudan'] },
  { iso2: 'SR', iso3: 'SUR', name: 'Suriname', aliases: ['Republic of Suriname'] },
  { iso2: 'SJ', iso3: 'SJM', name: 'Svalbard and Jan Mayen', aliases: [] },
  { iso2: 'SE', iso3: 'SWE', name: 'Sweden', aliases: ['Kingdom of Sweden', 'Sverige'] },
  { iso2: 'CH', iso3: 'CHE', name: 'Switzerland', aliases: ['Swiss Confederation', 'Schweiz', 'Suisse', 'Svizzera'] },
  { iso2: 'SY', iso3: 'SYR', name: 'Syria', aliases: ['Syrian Arab Republic'] },
  { iso2: 'TW', iso3: 'TWN', name: 'Taiwan', aliases: ['Taiwan Province of China', 'Republic of China'] },
  { iso2: 'TJ', iso3: 'TJK', name: 'Tajikistan', aliases: ['Republic of Tajikistan'] },
  { iso2: 'TZ', iso3: 'TZA', name: 'Tanzania', aliases: ['United Republic of Tanzania'] },
  { iso2: 'TH', iso3: 'THA', name: 'Thailand', aliases: ['Kingdom of Thailand'] },
  { iso2: 'TL', iso3: 'TLS', name: 'Timor-Leste', aliases: ['East Timor', 'Timor Leste'] },
  { iso2: 'TG', iso3: 'TGO', name: 'Togo', aliases: ['Togolese Republic'] },
  { iso2: 'TK', iso3: 'TKL', name: 'Tokelau', aliases: [] },
  { iso2: 'TO', iso3: 'TON', name: 'Tonga', aliases: ['Kingdom of Tonga'] },
  { iso2: 'TT', iso3: 'TTO', name: 'Trinidad and Tobago', aliases: ['Republic of Trinidad and Tobago'] },
  { iso2: 'TN', iso3: 'TUN', name: 'Tunisia', aliases: ['Republic of Tunisia'] },
  { iso2: 'TR', iso3: 'TUR', name: 'Turkey', aliases: ['Turkiye', 'Türkiye', 'Republic of Turkey', 'Republic of Turkiye'] },
  { iso2: 'TM', iso3: 'TKM', name: 'Turkmenistan', aliases: [] },
  { iso2: 'TC', iso3: 'TCA', name: 'Turks and Caicos Islands', aliases: [] },
  { iso2: 'TV', iso3: 'TUV', name: 'Tuvalu', aliases: [] },
  { iso2: 'UG', iso3: 'UGA', name: 'Uganda', aliases: ['Republic of Uganda'] },
  { iso2: 'UA', iso3: 'UKR', name: 'Ukraine', aliases: [] },
  { iso2: 'AE', iso3: 'ARE', name: 'United Arab Emirates', aliases: ['UAE'] },
  { iso2: 'GB', iso3: 'GBR', name: 'United Kingdom', aliases: ['UK', 'Great Britain', 'United Kingdom of Great Britain and Northern Ireland', 'Britain'] },
  { iso2: 'US', iso3: 'USA', name: 'United States', aliases: ['United States of America'] },
  { iso2: 'UM', iso3: 'UMI', name: 'United States Minor Outlying Islands', aliases: [] },
  { iso2: 'UY', iso3: 'URY', name: 'Uruguay', aliases: ['Oriental Republic of Uruguay'] },
  { iso2: 'UZ', iso3: 'UZB', name: 'Uzbekistan', aliases: ['Republic of Uzbekistan'] },
  { iso2: 'VU', iso3: 'VUT', name: 'Vanuatu', aliases: ['Republic of Vanuatu'] },
  { iso2: 'VE', iso3: 'VEN', name: 'Venezuela', aliases: ['Bolivarian Republic of Venezuela'] },
  { iso2: 'VN', iso3: 'VNM', name: 'Vietnam', aliases: ['Viet Nam', 'Socialist Republic of Vietnam'] },
  { iso2: 'VG', iso3: 'VGB', name: 'British Virgin Islands', aliases: ['Virgin Islands British'] },
  { iso2: 'VI', iso3: 'VIR', name: 'US Virgin Islands', aliases: ['United States Virgin Islands', 'Virgin Islands US'] },
  { iso2: 'WF', iso3: 'WLF', name: 'Wallis and Futuna', aliases: [] },
  { iso2: 'EH', iso3: 'ESH', name: 'Western Sahara', aliases: [] },
  { iso2: 'YE', iso3: 'YEM', name: 'Yemen', aliases: ['Republic of Yemen'] },
  { iso2: 'ZM', iso3: 'ZMB', name: 'Zambia', aliases: ['Republic of Zambia'] },
  { iso2: 'ZW', iso3: 'ZWE', name: 'Zimbabwe', aliases: ['Republic of Zimbabwe'] }
] as const;

/**
 * Ambiguous unqualified country names/codes that map to multiple ISO-3166-1 entities.
 * Always rejected so identity verification never silently guesses the wrong issuing country.
 */
const AMBIGUOUS_COUNTRY_INPUTS = new Set<string>([
  'CONGO',
  'KOREA',
  'VIRGIN ISLANDS',
  'SAINT MARTIN',
  'ST MARTIN',
  'AMERICA',
  'CHINA REPUBLIC',
  'REPUBLIC OF CHINA TAIWAN',
  'EUROPE',
  'EU',
  'EUROPEAN UNION',
  'ASIA',
  'AFRICA',
  'GLOBAL',
  'INTERNATIONAL',
  'UNKNOWN',
  'N A',
  'NONE'
]);

function normalizeLookupKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BY_ISO2 = new Map<string, IsoCountryEntry>();
const BY_LOOKUP_KEY = new Map<string, IsoCountryEntry>();
const OCR_MATCH_CANDIDATES: Array<{ key: string; regex: RegExp; entry: IsoCountryEntry }> = [];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

for (const entry of ISO_3166_1_COUNTRIES) {
  BY_ISO2.set(entry.iso2, entry);
  BY_LOOKUP_KEY.set(entry.iso2, entry);
  BY_LOOKUP_KEY.set(entry.iso3, entry);

  const labels = [entry.name, ...entry.aliases];
  for (const label of labels) {
    const key = normalizeLookupKey(label);
    if (!key) continue;
    if (!BY_LOOKUP_KEY.has(key)) {
      BY_LOOKUP_KEY.set(key, entry);
    }
    if (key.length >= 5) {
      OCR_MATCH_CANDIDATES.push({
        key,
        regex: new RegExp(`(?:^|[^A-Z0-9])${escapeRegExp(key)}(?:$|[^A-Z0-9])`),
        entry
      });
    }
  }
}

// Match longer official names before shorter substrings (e.g., "SOUTH SUDAN" before "SUDAN",
// "DOMINICAN REPUBLIC" before "DOMINICA", "PAPUA NEW GUINEA" before "GUINEA").
OCR_MATCH_CANDIDATES.sort((a, b) => b.key.length - a.key.length);

export function getCountryByIso2(iso2: string | null | undefined): IsoCountryEntry | null {
  if (typeof iso2 !== 'string') return null;
  return BY_ISO2.get(iso2.trim().toUpperCase()) ?? null;
}

/**
 * Strictly resolves an ISO-2, ISO-3, or recognized country name/alias to its
 * canonical ISO-3166-1 alpha-2 entry. Rejects empty, ambiguous, or unknown values.
 */
export function resolveCanonicalCountry(
  raw: string | null | undefined
): CountryResolutionResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'Enter a valid document issuing country (ISO code or full country name).'
    };
  }
  const key = normalizeLookupKey(raw);
  if (!key) {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'Enter a valid document issuing country (ISO code or full country name).'
    };
  }
  if (AMBIGUOUS_COUNTRY_INPUTS.has(key)) {
    return {
      ok: false,
      reason: 'AMBIGUOUS',
      message:
        'Enter a specific issuing country name or ISO code (for example, "South Korea" / "KR" instead of "Korea", or "DR Congo" / "CD" instead of "Congo").'
    };
  }
  const exact = BY_LOOKUP_KEY.get(key);
  if (exact) {
    return { ok: true, country: exact };
  }
  return {
    ok: false,
    reason: 'UNKNOWN',
    message: 'Unrecognized issuing country. Enter a valid ISO-3166-1 country name or code (e.g., Pakistan or PK).'
  };
}

/**
 * Strict canonicalization helper returning ISO-3166-1 alpha-2 or null.
 * Never echoes arbitrary unrecognized strings.
 */
export function normalizeCountryCodeOrNull(raw: string | null | undefined): string | null {
  const res = resolveCanonicalCountry(raw);
  return res.ok ? res.country.iso2 : null;
}

/**
 * Safely finds an unambiguous issuing country mention inside OCR text.
 * Matches longest official country names/aliases on word boundaries only.
 */
export function findCountryInOcrText(rawText: string | null | undefined): string | null {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const normalizedText = normalizeLookupKey(rawText);
  if (!normalizedText) return null;

  for (const candidate of OCR_MATCH_CANDIDATES) {
    if (candidate.regex.test(normalizedText)) {
      return candidate.entry.iso2;
    }
  }
  return null;
}

/**
 * Returns deduplicated uppercase country keys for backward-compatible duplicate-hash
 * lookups against legacy rows stored before canonical ISO-2 hashing was enforced.
 * Always places canonical ISO-2 first.
 */
export function getCountryHashLookupVariants(
  canonicalIso2: string,
  rawCountryInput?: string | null
): string[] {
  const entry = getCountryByIso2(canonicalIso2);
  const variants: string[] = [];
  const add = (value: string | null | undefined) => {
    if (typeof value !== 'string') return;
    const cleaned = value.replace(/\s+/g, ' ').trim().toUpperCase();
    if (cleaned.length >= 2 && !variants.includes(cleaned)) {
      variants.push(cleaned);
    }
  };

  add(canonicalIso2);
  if (rawCountryInput) {
    add(rawCountryInput);
  }
  if (entry) {
    add(entry.iso3);
    add(entry.name);
    for (const alias of entry.aliases) {
      add(alias);
    }
  }
  return variants;
}
