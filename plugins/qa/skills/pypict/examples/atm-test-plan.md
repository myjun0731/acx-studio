# ATM System Test Plan
## Using PICT (Pairwise Independent Combinatorial Testing)

**System:** SecureBank ATM Model SB-5000
**Version:** 1.0
**Test Plan Version:** 1.0
**Date:** October 19, 2025
**Test Methodology:** Pairwise Combinatorial Testing

---

## 1. Executive Summary

This test plan uses Pairwise Independent Combinatorial Testing (PICT) to efficiently test the ATM system with comprehensive coverage while minimizing the number of test cases. The approach reduces test cases by more than 99% compared to exhaustive testing while still covering every allowed pair of parameter values.

**Key Statistics:**
- **Total Test Cases Generated:** 46 (13 seed rows + 33 generated rows)
- **Parameters Tested:** 8
- **Total Possible Combinations:** 19,440 (exhaustive); 1,785 of them satisfy the constraints
- **Pairwise Test Cases:** 46 (99.76% reduction)
- **Constraints Applied:** 16 business rules
- **Coverage Level:** All 302 2-way (pairwise) value pairs that the constraints allow

---

## 2. PICT Model

The following model defines all parameters, their values, and business rule constraints:

```
# ATM System Test Model
# Based on SecureBank ATM Model SB-5000 Specification v1.0

# Parameters
TransactionType: Withdrawal, Deposit, BalanceInquiry, Transfer, PINChange
CardType: EMVChip, MagStripe, Invalid
PINStatus: Valid, Invalid_1st, Invalid_2nd, Invalid_3rd
AccountType: Checking, Savings, Both
TransactionAmount: Within_Limit, At_Max_Transaction, Exceeds_Transaction, Exceeds_Daily
CashAvailability: Sufficient, Insufficient, Empty
NetworkStatus: Connected_Primary, Connected_Backup, Disconnected
CardCondition: Good, Damaged, Expired

# Constraints based on ATM business rules

# Invalid cards cannot complete transactions
IF [CardType] = "Invalid" THEN [TransactionType] = "Withdrawal";
IF [CardType] = "Invalid" THEN [PINStatus] = "Valid";

# Balance inquiry doesn't need cash or specific amounts
IF [TransactionType] = "BalanceInquiry" THEN [TransactionAmount] = "Within_Limit";
IF [TransactionType] = "BalanceInquiry" THEN [CashAvailability] = "Sufficient";

# PIN change doesn't need cash or specific amounts
IF [TransactionType] = "PINChange" THEN [TransactionAmount] = "Within_Limit";
IF [TransactionType] = "PINChange" THEN [CashAvailability] = "Sufficient";

# Deposits don't check cash availability in dispenser
IF [TransactionType] = "Deposit" THEN [CashAvailability] = "Sufficient";

# Transfer doesn't need cash from dispenser
IF [TransactionType] = "Transfer" THEN [CashAvailability] = "Sufficient";

# Withdrawals require checking cash and transaction limits
IF [TransactionType] = "Withdrawal" AND [CashAvailability] = "Empty" THEN [TransactionAmount] = "Within_Limit";

# After 3rd invalid PIN, card should be retained regardless of transaction
IF [PINStatus] = "Invalid_3rd" THEN [TransactionType] = "Withdrawal";

# Damaged or expired cards should fail before PIN validation
IF [CardCondition] = "Damaged" THEN [PINStatus] = "Valid";
IF [CardCondition] = "Expired" THEN [PINStatus] = "Valid";

# Network disconnection affects all transaction types similarly
IF [NetworkStatus] = "Disconnected" THEN [TransactionType] IN {"Withdrawal", "Deposit", "Transfer"};

# Amount constraints only apply to withdrawal and deposit
IF [TransactionAmount] = "Exceeds_Daily" THEN [TransactionType] IN {"Withdrawal", "Deposit"};
IF [TransactionAmount] = "Exceeds_Transaction" THEN [TransactionType] IN {"Withdrawal", "Deposit"};
IF [TransactionAmount] = "At_Max_Transaction" THEN [TransactionType] IN {"Withdrawal", "Deposit"};
```

---

## 3. Parameter Definitions

### 3.1 TransactionType
- **Withdrawal:** Cash withdrawal from account
- **Deposit:** Cash deposit to account
- **BalanceInquiry:** Check account balance
- **Transfer:** Transfer funds between accounts
- **PINChange:** Change ATM PIN

### 3.2 CardType
- **EMVChip:** Card with EMV chip (current standard)
- **MagStripe:** Magnetic stripe only card (legacy)
- **Invalid:** Unrecognized or damaged card data

### 3.3 PINStatus
- **Valid:** Correct PIN entered
- **Invalid_1st:** First incorrect PIN attempt
- **Invalid_2nd:** Second incorrect PIN attempt
- **Invalid_3rd:** Third incorrect PIN attempt (triggers card retention)

### 3.4 AccountType
- **Checking:** Checking account only
- **Savings:** Savings account only
- **Both:** Multiple accounts available

### 3.5 TransactionAmount
- **Within_Limit:** Amount within all limits
- **At_Max_Transaction:** At maximum per-transaction limit ($500 for withdrawal)
- **Exceeds_Transaction:** Exceeds per-transaction limit
- **Exceeds_Daily:** Exceeds daily limit ($1,000)

### 3.6 CashAvailability
- **Sufficient:** ATM has enough cash
- **Insufficient:** ATM has some cash but not enough for transaction
- **Empty:** ATM is out of cash

### 3.7 NetworkStatus
- **Connected_Primary:** Using primary broadband connection
- **Connected_Backup:** Failover to 4G/LTE backup
- **Disconnected:** No network connectivity

### 3.8 CardCondition
- **Good:** Card is in good condition
- **Damaged:** Card is damaged/unreadable
- **Expired:** Card has expired

---

## 4. Generated Test Cases

This table was produced from the model in Section 2 with a greedy pairwise generator, not with the PICT binary. Rows 1-13 are seed rows: a nominal success for each transaction type (rows 1-5, plus a backup-network withdrawal in row 6) and one row for each amount, cash and network/account business-rule error (rows 7-13); card and PIN errors come from the generated rows. They play the same role as a PICT `/e:` seeding file. Rows 14-46 complete the pairwise coverage. Every row satisfies all 16 constraints, and together the rows cover all 302 allowed value pairs. Running `pict` on the same model produces a different but equally valid suite, so the row count and order will differ.

Expected outputs apply the checks in this order, and the first failing check decides the result: card type, card condition, PIN, network, account (a transfer needs `Both`), amount limits, cash in the dispenser. Pairwise packs several fault values into one row, so many generated rows stop at an early check (input masking). To keep only one fault value in each row, mark fault values with PICT's `~` negative-value prefix.

| Test # | Transaction Type | Card Type | PIN Status | Account Type | Transaction Amount | Cash Availability | Network Status | Card Condition | Expected Output |
|--------|-----------------|-----------|------------|--------------|-------------------|-------------------|----------------|---------------|-----------------|
| 1 | Withdrawal | EMVChip | Valid | Checking | Within_Limit | Sufficient | Connected_Primary | Good | Success: Cash dispensed - Receipt printed |
| 2 | Deposit | MagStripe | Valid | Savings | At_Max_Transaction | Sufficient | Connected_Backup | Good | Success: Deposit accepted - Receipt printed (Backup network) |
| 3 | BalanceInquiry | EMVChip | Valid | Both | Within_Limit | Sufficient | Connected_Backup | Good | Success: Balance displayed and printed (Backup network) |
| 4 | Transfer | MagStripe | Valid | Both | Within_Limit | Sufficient | Connected_Primary | Good | Success: Transfer completed - Receipt printed |
| 5 | PINChange | EMVChip | Valid | Savings | Within_Limit | Sufficient | Connected_Primary | Good | Success: PIN changed successfully |
| 6 | Withdrawal | MagStripe | Valid | Both | At_Max_Transaction | Sufficient | Connected_Backup | Good | Success: Cash dispensed - Receipt printed (Backup network) |
| 7 | Withdrawal | EMVChip | Valid | Savings | Exceeds_Transaction | Sufficient | Connected_Primary | Good | Error: Transaction exceeds maximum withdrawal amount ($500) |
| 8 | Withdrawal | MagStripe | Valid | Checking | Exceeds_Daily | Sufficient | Connected_Backup | Good | Error: Transaction exceeds daily withdrawal limit ($1,000) |
| 9 | Deposit | EMVChip | Valid | Both | Exceeds_Transaction | Sufficient | Connected_Primary | Good | Error: Deposit exceeds maximum amount ($5,000) |
| 10 | Withdrawal | EMVChip | Valid | Both | Within_Limit | Insufficient | Connected_Primary | Good | Error: Insufficient cash in ATM for this amount |
| 11 | Withdrawal | MagStripe | Valid | Savings | Within_Limit | Empty | Connected_Backup | Good | Error: ATM out of cash - Please try another location |
| 12 | Deposit | MagStripe | Valid | Checking | Within_Limit | Sufficient | Disconnected | Good | Error: Cannot connect to bank - Transaction unavailable |
| 13 | Transfer | EMVChip | Valid | Checking | Within_Limit | Sufficient | Connected_Backup | Good | Error: Transfer requires multiple accounts |
| 14 | Withdrawal | EMVChip | Invalid_1st | Both | Within_Limit | Empty | Connected_Primary | Good | Error: Incorrect PIN - 2 attempts remaining |
| 15 | BalanceInquiry | EMVChip | Valid | Checking | Within_Limit | Sufficient | Connected_Primary | Expired | Error: Card expired - Please contact your bank |
| 16 | Deposit | EMVChip | Invalid_2nd | Both | Exceeds_Daily | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 1 attempt remaining |
| 17 | Withdrawal | Invalid | Valid | Savings | Exceeds_Daily | Insufficient | Disconnected | Damaged | Error: Card not recognized - Transaction declined |
| 18 | Withdrawal | EMVChip | Invalid_3rd | Checking | Exceeds_Transaction | Sufficient | Connected_Backup | Good | Error: Maximum PIN attempts exceeded - Card retained |
| 19 | Withdrawal | Invalid | Valid | Checking | Within_Limit | Empty | Connected_Backup | Damaged | Error: Card not recognized - Transaction declined |
| 20 | Withdrawal | Invalid | Valid | Checking | At_Max_Transaction | Insufficient | Connected_Primary | Expired | Error: Card not recognized - Transaction declined |
| 21 | Deposit | EMVChip | Valid | Both | At_Max_Transaction | Sufficient | Connected_Primary | Damaged | Error: Card unreadable - Please use another card |
| 22 | Withdrawal | EMVChip | Invalid_3rd | Savings | Within_Limit | Empty | Connected_Primary | Good | Error: Maximum PIN attempts exceeded - Card retained |
| 23 | Deposit | EMVChip | Invalid_1st | Checking | At_Max_Transaction | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 2 attempts remaining |
| 24 | Withdrawal | EMVChip | Valid | Checking | Exceeds_Transaction | Sufficient | Connected_Primary | Damaged | Error: Card unreadable - Please use another card |
| 25 | Transfer | EMVChip | Valid | Savings | Within_Limit | Sufficient | Connected_Primary | Damaged | Error: Card unreadable - Please use another card |
| 26 | Withdrawal | MagStripe | Invalid_3rd | Both | At_Max_Transaction | Sufficient | Disconnected | Good | Error: Maximum PIN attempts exceeded - Card retained |
| 27 | Withdrawal | Invalid | Valid | Both | Exceeds_Transaction | Sufficient | Connected_Primary | Good | Error: Card not recognized - Transaction declined |
| 28 | Withdrawal | EMVChip | Invalid_2nd | Savings | Within_Limit | Empty | Connected_Primary | Good | Error: Incorrect PIN - 1 attempt remaining |
| 29 | Deposit | EMVChip | Valid | Both | Exceeds_Transaction | Sufficient | Connected_Primary | Expired | Error: Card expired - Please contact your bank |
| 30 | PINChange | EMVChip | Valid | Both | Within_Limit | Sufficient | Connected_Primary | Expired | Error: Card expired - Please contact your bank |
| 31 | BalanceInquiry | EMVChip | Invalid_1st | Savings | Within_Limit | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 2 attempts remaining |
| 32 | Transfer | EMVChip | Invalid_1st | Both | Within_Limit | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 2 attempts remaining |
| 33 | PINChange | MagStripe | Valid | Checking | Within_Limit | Sufficient | Connected_Primary | Damaged | Error: Card unreadable - Please use another card |
| 34 | PINChange | EMVChip | Invalid_2nd | Checking | Within_Limit | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 1 attempt remaining |
| 35 | Withdrawal | MagStripe | Valid | Savings | Within_Limit | Empty | Disconnected | Expired | Error: Card expired - Please contact your bank |
| 36 | Transfer | EMVChip | Valid | Checking | Within_Limit | Sufficient | Connected_Primary | Expired | Error: Card expired - Please contact your bank |
| 37 | BalanceInquiry | EMVChip | Valid | Checking | Within_Limit | Sufficient | Connected_Primary | Damaged | Error: Card unreadable - Please use another card |
| 38 | Transfer | EMVChip | Invalid_2nd | Both | Within_Limit | Sufficient | Disconnected | Good | Error: Incorrect PIN - 1 attempt remaining |
| 39 | Withdrawal | MagStripe | Invalid_1st | Savings | Exceeds_Transaction | Insufficient | Disconnected | Good | Error: Incorrect PIN - 2 attempts remaining |
| 40 | Deposit | EMVChip | Invalid_2nd | Both | At_Max_Transaction | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 1 attempt remaining |
| 41 | Deposit | EMVChip | Invalid_1st | Checking | Exceeds_Daily | Sufficient | Connected_Primary | Good | Error: Incorrect PIN - 2 attempts remaining |
| 42 | BalanceInquiry | MagStripe | Invalid_2nd | Checking | Within_Limit | Sufficient | Connected_Backup | Good | Error: Incorrect PIN - 1 attempt remaining |
| 43 | Withdrawal | EMVChip | Invalid_2nd | Both | Exceeds_Transaction | Insufficient | Connected_Primary | Good | Error: Incorrect PIN - 1 attempt remaining |
| 44 | PINChange | EMVChip | Invalid_1st | Savings | Within_Limit | Sufficient | Connected_Backup | Good | Error: Incorrect PIN - 2 attempts remaining |
| 45 | Withdrawal | EMVChip | Valid | Checking | Exceeds_Daily | Insufficient | Connected_Backup | Expired | Error: Card expired - Please contact your bank |
| 46 | Withdrawal | EMVChip | Invalid_3rd | Checking | Exceeds_Daily | Insufficient | Connected_Primary | Good | Error: Maximum PIN attempts exceeded - Card retained |

---

## 5. Test Coverage Analysis

### 5.1 Coverage by Transaction Type
- **Withdrawal:** 21 test cases (46%)
- **Deposit:** 9 test cases (20%)
- **BalanceInquiry:** 5 test cases (11%)
- **Transfer:** 6 test cases (13%)
- **PINChange:** 5 test cases (11%)

### 5.2 Coverage by Outcome Type
- **Success Scenarios:** 6 test cases (13%)
- **Error Scenarios:** 40 test cases (87%)

### 5.3 Critical Scenarios Covered
✅ All transaction types tested
✅ All card types tested
✅ All PIN scenarios including card retention
✅ Transaction limit enforcement
✅ Daily limit enforcement
✅ Cash availability scenarios
✅ Network failover testing
✅ Card condition validation
✅ Account type validation

---

## 6. Test Execution Guidelines

### 6.1 Pre-Test Setup
1. **ATM Configuration:**
   - Load cash cassettes with sufficient bills
   - Verify all hardware components operational
   - Configure transaction limits as per specification
   - Ensure primary and backup network connections

2. **Test Cards:**
   - Prepare EMV chip cards (valid, expired)
   - Prepare magnetic stripe cards (valid, damaged)
   - Prepare invalid/unrecognized cards

3. **Test Accounts:**
   - Create test accounts (checking, savings, both)
   - Set known balances for verification
   - Configure daily withdrawal limits

### 6.2 Test Execution Process

For each test case:

1. **Setup:** Configure ATM and account per test parameters
2. **Execute:** Perform transaction as specified
3. **Observe:** Record actual outcome
4. **Verify:** Compare with expected output
5. **Log:** Document results and any deviations
6. **Reset:** Return ATM to initial state for next test

### 6.3 Pass/Fail Criteria

**Pass:**
- Actual output matches expected output exactly
- Transaction completes within specified time limits
- Receipt printed (if applicable) with correct information
- Audit log entry created correctly

**Fail:**
- Output differs from expected
- System error or crash occurs
- Transaction timeout
- Incorrect receipt or no receipt when expected
- Security validation bypassed

---

## 7. Test Environment Requirements

### 7.1 Hardware
- ATM with all components operational
- Network connectivity (primary and backup)
- Cash cassettes with mixed denominations
- Receipt paper loaded
- Test cards (various types)

### 7.2 Software
- ATM application software v1.0
- Test transaction processing environment
- Network simulation tools for failover testing
- Monitoring and logging tools

### 7.3 Test Data
- Valid test account credentials
- Multiple account types
- Known account balances
- Expired and invalid cards for negative testing

---

## 8. Risk-Based Testing Priorities

### Priority 1 (Critical) - Must Pass
- Test Cases: 1, 3, 7-8, 10-12, 17-20, 22, 26-27, 46
- **Focus:** Core transactions, card retention, invalid card detection, withdrawal limits, cash availability, network failure

### Priority 2 (High) - Should Pass
- Test Cases: 9, 13-16, 21, 23-25, 28-45
- **Focus:** PIN retry handling, card condition, deposit limit, account validation

### Priority 3 (Medium) - Nice to Pass
- Test Cases: 2, 4-6
- **Focus:** Remaining success paths (PIN change, transfer, maximum amounts, backup network)

---

## 9. Traceability Matrix

A test case is listed only where its expected output exercises the requirement (the first failing check, or a success on that path).

| Requirement | Test Cases | Coverage |
|-------------|------------|----------|
| SEC-001: PIN Validation | 14, 16, 18, 22-23, 26, 28, 31-32, 34, 38-44, 46 | ✅ Full |
| SEC-002: Card Retention | 18, 22, 26, 46 | ✅ Full |
| SEC-003: Invalid Card Detection | 15, 17, 19-21, 24-25, 27, 29-30, 33, 35-37, 45 | ✅ Full |
| TXN-001: Withdrawal Limits | 6-8 | ✅ Full |
| TXN-002: Deposit Limits | 2, 9 | ✅ Full |
| TXN-003: Cash Availability | 10-11 | ✅ Full |
| NET-001: Primary Network | 1, 4-5 | ✅ Full |
| NET-002: Backup Network | 2-3, 6 | ✅ Full |
| NET-003: Network Failure | 12 | ✅ Full |
| ACC-001: Account Validation | 13 | ✅ Full |
| HW-001: All Transaction Types | 1-6 | ✅ Full |

---

## 10. Defect Reporting Template

When logging defects, include:

- **Test Case Number:** Reference from this plan
- **Severity:** Critical / High / Medium / Low
- **Steps to Reproduce:** Detailed steps with parameters
- **Expected Result:** From test plan
- **Actual Result:** What actually occurred
- **Screenshots/Logs:** Evidence of failure
- **Environment:** Hardware/software configuration
- **Impact:** User experience or security implications

---

## 11. Test Metrics to Track

- **Total Test Cases:** 46
- **Test Cases Executed:** _____
- **Test Cases Passed:** _____
- **Test Cases Failed:** _____
- **Test Cases Blocked:** _____
- **Pass Rate:** _____%
- **Defects Found:** _____
- **Critical Defects:** _____
- **Test Execution Time:** _____ hours

---

## 12. How to Use This Test Plan

### 12.1 Generating More Test Cases

If you need to generate additional test cases or modify the model:

1. **Edit the PICT model** (Section 2) with new parameters or constraints
2. **Use online PICT tools:**
   - https://pairwise.yuuniworks.com/
   - https://pairwise.teremokgames.com/
3. **Or install PICT locally:**
   - Download from: https://github.com/microsoft/pict
   - Run: `pict atm_model.txt`
   - To force rows 1-13 into the output, save them as a seeding file (tab-separated, first line = parameter names) and run `pict atm_model.txt /e:atm_seed.txt`

### 12.2 Customizing for Your Environment

- Adjust transaction limits in parameter values
- Add/remove card types based on your supported standards
- Modify network scenarios based on your infrastructure
- Add language parameters for internationalization testing

### 12.3 Integration with Test Management Tools

This test plan can be imported into:
- JIRA Test Management
- TestRail
- Azure Test Plans
- HP ALM/Quality Center
- Any tool accepting CSV or Excel format

---

## 13. Appendices

### Appendix A: PICT Syntax Reference

**Basic Syntax:**
```
ParameterName: Value1, Value2, Value3
```

**Constraints:**
```
IF [Parameter1] = "Value" THEN [Parameter2] = "OtherValue";
IF [Parameter1] <> "Value" THEN [Parameter2] IN {"Value1", "Value2"};
```

**Operators:**
- `=` Equal to
- `<>` Not equal to
- `>` Greater than
- `<` Less than
- `>=` Greater than or equal
- `<=` Less than or equal
- `IN` Member of set
- `AND` Logical AND
- `OR` Logical OR
- `NOT` Logical NOT

### Appendix B: Testing Best Practices

1. **Isolate Test Cases:** Each test should be independent
2. **Reset State:** Return to known state between tests
3. **Document Deviations:** Log any variations from expected behavior
4. **Verify Logs:** Check audit logs for each transaction
5. **Test Security:** Never skip security-related test cases
6. **Monitor Performance:** Track response times
7. **Test Recovery:** Include abnormal termination scenarios
8. **Backup Testing:** Verify backup systems work as expected

### Appendix C: Common Issues and Solutions

| Issue | Possible Cause | Solution |
|-------|---------------|----------|
| Card retention doesn't trigger | Security settings | Verify max PIN attempts configuration |
| Network failover fails | Backup not configured | Check 4G/LTE connection settings |
| Receipt not printing | Paper jam / Empty | Check printer status before testing |
| Transaction timeout | Network latency | Verify network performance meets spec |
| Limits not enforced | Configuration error | Verify transaction limit settings |

---

## Document Revision History

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | Oct 19, 2025 | Test Team | Initial test plan with PICT methodology |

---

**Approval:**

Test Manager: _________________ Date: _________

QA Lead: _________________ Date: _________

Project Manager: _________________ Date: _________
