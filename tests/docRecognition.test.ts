import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyDocument, uniqueName } from '../src/lib/docRecognition.ts'

test('recognizes common documents', () => {
  assert.equal(classifyDocument("Government of the People's Republic of Bangladesh National ID Card Date of Birth"), 'National-ID')
  assert.equal(classifyDocument('PASSPORT P<BGDRAHMAN<<KARIM<<<<<<<<'), 'Passport')
  assert.equal(classifyDocument('BRTA Driving Licence Licence No 123'), 'Driving-Licence')
  assert.equal(classifyDocument('Board of Intermediate and Secondary Education Secondary School Certificate Examination 2014'), 'SSC-Certificate-2014')
  assert.equal(classifyDocument('BRAC Bank statement of account closing balance'), 'BRAC-Bank-Statement')
})

test('keeps the original name when unsure', () => {
  assert.equal(classifyDocument('happy birthday my friend selfie 2024'), null)
  assert.equal(classifyDocument('Remember to renew your passport next week'), null)
})

test('adds a suffix instead of reusing a name', () => {
  assert.equal(uniqueName('Passport', 'IMG_1.JPG', ['passport.jpg', 'Passport-2.jpg']), 'Passport-3.jpg')
})
