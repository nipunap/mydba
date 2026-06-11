import { QueryAnonymizer } from '../query-anonymizer';

describe('QueryAnonymizer', () => {
    let anonymizer: QueryAnonymizer;

    beforeEach(() => {
        anonymizer = new QueryAnonymizer();
    });

    describe('anonymize', () => {
        it('should anonymize string literals', () => {
            const query = "SELECT * FROM users WHERE name = 'John Doe' AND email = 'john@example.com'";
            const result = anonymizer.anonymize(query);

            expect(result).not.toContain('John Doe');
            expect(result).not.toContain('john@example.com');
            expect(result).toContain('?');
        });

        it('should anonymize numeric literals', () => {
            const query = 'SELECT * FROM orders WHERE amount > 1000 AND user_id = 12345';
            const result = anonymizer.anonymize(query);

            expect(result).not.toContain('1000');
            expect(result).not.toContain('12345');
            expect(result).toContain('?');
        });

        it('should preserve SQL keywords and structure', () => {
            const query = "SELECT * FROM users WHERE age > 25 AND status = 'active'";
            const result = anonymizer.anonymize(query);

            expect(result).toContain('SELECT');
            expect(result).toContain('FROM');
            expect(result).toContain('WHERE');
            expect(result).toContain('AND');
            expect(result).toContain('users');
        });

        it('should handle queries with no sensitive data', () => {
            const query = 'SELECT * FROM users';
            const result = anonymizer.anonymize(query);

            expect(result).toBe(query);
        });

        it('should handle empty strings', () => {
            const result = anonymizer.anonymize('');
            expect(result).toBe('');
        });

        it('should anonymize IN clauses', () => {
            const query = "SELECT * FROM users WHERE id IN (1, 2, 3, 4, 5)";
            const result = anonymizer.anonymize(query);

            // Each literal is anonymized individually
            expect(result).toContain('IN (?, ?, ?, ?, ?)');
            expect(result).not.toContain('1');
            expect(result).not.toContain('2');
        });
    });

    describe('hasSensitiveData', () => {
        it('should detect email addresses', () => {
            const query = "SELECT * FROM users WHERE email = 'user@example.com'";
            expect(anonymizer.hasSensitiveData(query)).toBe(true);
        });

        it('should detect credit card patterns', () => {
            const query = "UPDATE payments SET card = '4532-1234-5678-9010'";
            expect(anonymizer.hasSensitiveData(query)).toBe(true);
        });

        it('should detect phone numbers', () => {
            const query = "SELECT * FROM contacts WHERE phone = '555-123-4567'";
            expect(anonymizer.hasSensitiveData(query)).toBe(true);
        });

        it('should detect SSN patterns', () => {
            const query = "INSERT INTO users (ssn) VALUES ('123-45-6789')";
            expect(anonymizer.hasSensitiveData(query)).toBe(true);
        });

        it('should not flag normal queries', () => {
            const query = 'SELECT * FROM users WHERE status = "active"';
            expect(anonymizer.hasSensitiveData(query)).toBe(false);
        });

        it('should handle empty strings', () => {
            expect(anonymizer.hasSensitiveData('')).toBe(false);
        });
    });

    describe('edge cases', () => {
        it('should handle queries with escaped quotes', () => {
            const query = "SELECT * FROM users WHERE name = 'John\\'s Computer'";
            const result = anonymizer.anonymize(query);

            expect(result).toBeDefined();
            expect(result.length).toBeGreaterThan(0);
        });

        it('should strip line comments and not leak their content', () => {
            const query = "SELECT * FROM users -- This is a comment\nWHERE name = 'John'";
            const result = anonymizer.anonymize(query);

            expect(result).not.toContain('This is a comment');
            expect(result).toContain('WHERE');
        });

        it('should handle multi-line queries', () => {
            const query = `
                SELECT *
                FROM users
                WHERE email = 'test@example.com'
                  AND age > 25
            `;
            const result = anonymizer.anonymize(query);

            expect(result).not.toContain('test@example.com');
            expect(result).not.toContain('25');
        });

        it('should handle queries with special characters', () => {
            const query = "SELECT * FROM users WHERE name LIKE '%test%'";
            const result = anonymizer.anonymize(query);

            expect(result).toBeDefined();
        });
    });

    describe('stripComments', () => {
        it('should strip line comments with sensitive tokens', () => {
            const query = 'SELECT 1 -- api_key: supersecret';
            const result = anonymizer.stripComments(query);

            expect(result).not.toContain('api_key');
            expect(result).not.toContain('supersecret');
            expect(result).toContain('SELECT 1');
        });

        it('should strip block comments with sensitive data', () => {
            const query = 'SELECT /* password=abc123 */ id FROM users';
            const result = anonymizer.stripComments(query);

            expect(result).not.toContain('password');
            expect(result).not.toContain('abc123');
            expect(result).toContain('id FROM users');
        });

        it('should preserve token separation when replacing block comments', () => {
            const query = 'SELECT id/*c*/FROM users';
            const result = anonymizer.stripComments(query);

            expect(result).toContain('id');
            expect(result).toContain('FROM');
            // Tokens must not be merged
            expect(result).not.toContain('idFROM');
        });

        it('should strip an unterminated block comment to end of string', () => {
            const query = 'SELECT id /* unterminated';
            const result = anonymizer.stripComments(query);

            expect(result).not.toContain('unterminated');
            expect(result).toContain('SELECT id');
        });

        it('should strip multi-line block comments and preserve surrounding SQL', () => {
            const query = 'SELECT\n/* line one\nline two\ntoken: secret */\nid FROM users';
            const result = anonymizer.stripComments(query);

            expect(result).not.toContain('token');
            expect(result).not.toContain('secret');
            expect(result).toContain('SELECT');
            expect(result).toContain('id FROM users');
        });

        it('should not strip comment-like content inside string literals via anonymize()', () => {
            // The string '-- not a comment' should be replaced by the literal pass,
            // not double-processed by the comment-stripping pass
            const query = "SELECT * FROM users WHERE note = '-- not a comment'";
            const result = anonymizer.anonymize(query);

            // The whole literal becomes ?, comment-stripping must not touch it
            expect(result).toContain('note = ?');
            expect(result).not.toContain('-- not a comment');
        });

        it('should strip MySQL # line comments', () => {
            const query = 'SELECT id FROM users WHERE id = 1 # api_key: supersecret';
            const result = anonymizer.stripComments(query);

            expect(result).not.toContain('api_key');
            expect(result).not.toContain('supersecret');
            expect(result).toContain('SELECT id FROM users WHERE id = 1');
        });

        it('full pipeline: anonymize() + hasSensitiveData() returns false when token is only in a comment', () => {
            const query = "SELECT * FROM customers WHERE region = 'EU';\n-- deployment token MYSECRET";
            const anonymized = anonymizer.anonymize(query);

            expect(anonymized).not.toContain('MYSECRET');
            expect(anonymized).not.toContain('token');
            expect(anonymizer.hasSensitiveData(anonymized)).toBe(false);
        });
    });
});
