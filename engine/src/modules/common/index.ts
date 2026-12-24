// 題材模組（現代都市生活）：同題材的世界觀可以直接沿用。設計書的對照見 dev/architecture.md §3。
// 每個模組一個資料夾（例：body/、economy/），做完在這裡加一行。

import type { GameModule } from '../../kernel'
import { accessModule } from './access'
import { bodyModule } from './body'
import { contractModule } from './contract'
import { coursesModule } from './courses'
import { directorModule } from './director'
import { economyModule } from './economy'
import { encountersModule } from './encounters'
import { feedModule } from './feed'
import { hoursModule } from './hours'
import { housingModule } from './housing'
import { intimacyModule } from './intimacy'
import { inventoryModule } from './inventory'
import { livestreamModule } from './livestream'
import { occupationModule } from './occupation'
import { organizationModule } from './organization'
import { phoneModule } from './phone'
import { photosModule } from './photos'
import { platformModule } from './platform'
import { relationsModule } from './relations'
import { shopModule } from './shop'
import { skillsModule } from './skills'
import { tattoosModule } from './tattoos'
import { toysModule } from './toys'
import { treatmentModule } from './treatment'
import { wardrobeModule } from './wardrobe'

export const COMMON_MODULES: Record<string, GameModule> = {
  body: bodyModule,
  economy: economyModule,
  inventory: inventoryModule,
  wardrobe: wardrobeModule,
  relations: relationsModule,
  access: accessModule,
  hours: hoursModule,
  encounters: encountersModule,
  occupation: occupationModule,
  contract: contractModule,
  organization: organizationModule,
  housing: housingModule,
  phone: phoneModule,
  shop: shopModule,
  treatment: treatmentModule,
  courses: coursesModule,
  photos: photosModule,
  platform: platformModule,
  feed: feedModule,
  livestream: livestreamModule,
  skills: skillsModule,
  intimacy: intimacyModule,
  toys: toysModule,
  tattoos: tattoosModule,
  director: directorModule,
}
