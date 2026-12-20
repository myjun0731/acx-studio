# Testing Camel Routes

## Testing Camel Routes

```java
@QuarkusTest
@DisplayName("Business Rules Camel Route Tests")
class BusinessRulesRouteTest {

  @Inject
  CamelContext camelContext;

  @Inject
  ProducerTemplate producerTemplate;

  @InjectMock
  EventService eventService;

  @InjectMock
  DocumentValidator documentValidator;

  @InjectMock
  DocumentTransformer documentTransformer;

  private BusinessRulesPayload testPayload;

  @BeforeEach
  void setUp() {
    // ARRANGE - Test data
    testPayload = new BusinessRulesPayload();
    testPayload.setDocumentId(1L);
    testPayload.setFlowProfile(FlowProfile.BASIC);
  }

  @Nested
  @DisplayName("Tests for business-rules-publisher route")
  class BusinessRulesPublisher {

    @Test
    @DisplayName("Should successfully publish message to RabbitMQ")
    void givenValidPayload_whenPublish_thenMessageSentToQueue() throws Exception {
      // ARRANGE
      MockEndpoint mockRabbitMQ = camelContext.getEndpoint("mock:rabbitmq", MockEndpoint.class);
      mockRabbitMQ.expectedMessageCount(1);

      // Replace the route's last .to(...) (the spring-rabbitmq endpoint) with a mock.
      // AdviceWith changes persist in the shared @QuarkusTest CamelContext, so match by
      // position (ToDefinition, selectLast) rather than by URI to stay test-order independent.
      camelContext.getRouteController().stopRoute("business-rules-publisher");
      AdviceWith.adviceWith(camelContext, "business-rules-publisher", advice -> {
        advice.weaveByType(ToDefinition.class).selectLast().replace().to("mock:rabbitmq");
      });
      camelContext.getRouteController().startRoute("business-rules-publisher");

      // ACT
      producerTemplate.sendBody("direct:business-rules-publisher", testPayload);

      // ASSERT — body is a JSON String after .marshal().json(JsonLibrary.Jackson)
      mockRabbitMQ.assertIsSatisfied(5000);

      assertThat(mockRabbitMQ.getExchanges()).hasSize(1);
      String body = mockRabbitMQ.getExchanges().get(0).getIn().getBody(String.class);
      assertThat(body).contains("\"documentId\":1");
    }

    @Test
    @DisplayName("Should handle marshalling to JSON")
    void givenPayload_whenPublish_thenMarshalledToJson() throws Exception {
      // ARRANGE
      MockEndpoint mockMarshal = camelContext.getEndpoint("mock:marshal", MockEndpoint.class);
      mockMarshal.expectedMessageCount(1);

      // Replace the real RabbitMQ endpoint too, so this test passes when run on its own
      camelContext.getRouteController().stopRoute("business-rules-publisher");
      AdviceWith.adviceWith(camelContext, "business-rules-publisher", advice -> {
        advice.weaveByType(ToDefinition.class).selectLast().replace().to("mock:marshal");
      });
      camelContext.getRouteController().startRoute("business-rules-publisher");

      // ACT
      producerTemplate.sendBody("direct:business-rules-publisher", testPayload);

      // ASSERT
      mockMarshal.assertIsSatisfied(5000);

      String body = mockMarshal.getExchanges().get(0).getIn().getBody(String.class);
      assertThat(body).contains("\"documentId\":1");
      assertThat(body).contains("\"flowProfile\":\"BASIC\"");
    }
  }

  @Nested
  @DisplayName("Tests for document-processing route")
  class DocumentProcessing {

    @Test
    @DisplayName("Should route invoice to correct processor")
    void givenInvoiceType_whenProcess_thenRoutesToInvoiceProcessor() throws Exception {
      // ARRANGE
      MockEndpoint mockInvoice = camelContext.getEndpoint("mock:invoice", MockEndpoint.class);
      MockEndpoint mockCreditNote = camelContext.getEndpoint("mock:credit-note", MockEndpoint.class);
      mockInvoice.expectedMessageCount(1);
      mockInvoice.expectedHeaderReceived("documentType", "INVOICE");
      mockCreditNote.expectedMessageCount(1);
      // documentValidator and documentTransformer are unstubbed mocks: each returns null, so the
      // body is null after them, and choice() routes on the documentType header alone

      camelContext.getRouteController().stopRoute("document-processing");
      AdviceWith.adviceWith(camelContext, "document-processing", advice -> {
        // weaveByToUri matches only the .to(...) node; weaveByToString(".*direct:process-invoice.*")
        // would also match the whole choice() and replace every branch with the mock
        advice.weaveByToUri("direct:process-invoice").replace().to("mock:invoice");
        advice.weaveByToUri("direct:process-credit-note").replace().to("mock:credit-note");
      });
      camelContext.getRouteController().startRoute("document-processing");

      // ACT
      producerTemplate.sendBodyAndHeader("direct:process-document",
          testPayload, "documentType", "INVOICE");
      producerTemplate.sendBodyAndHeader("direct:process-document",
          testPayload, "documentType", "CREDIT_NOTE");   // must not reach the invoice processor

      // ASSERT
      mockInvoice.assertIsSatisfied(5000);
      mockCreditNote.assertIsSatisfied(5000);
    }

    @Test
    @DisplayName("Should handle validation errors gracefully")
    void givenValidationError_whenProcess_thenRoutesToErrorHandler() throws Exception {
      // ARRANGE
      // mockEndpointsAndSkip also covers the onException's .to(...); a weaveByToString
      // regex on the URI would match the whole OnException definition instead.
      MockEndpoint mockError =
          camelContext.getEndpoint("mock:direct:validation-error-handler", MockEndpoint.class);
      mockError.expectedMessageCount(1);

      camelContext.getRouteController().stopRoute("document-processing");
      AdviceWith.adviceWith(camelContext, "document-processing", advice -> {
        advice.mockEndpointsAndSkip("direct:validation-error-handler");
      });
      camelContext.getRouteController().startRoute("document-processing");

      // Mock validator bean to throw exception
      when(documentValidator.validate(any())).thenThrow(new ValidationException("Invalid document"));

      // ACT
      producerTemplate.sendBody("direct:process-document", testPayload);

      // ASSERT
      mockError.assertIsSatisfied(5000);

      // handled(true): Camel clears the exception and keeps it in EXCEPTION_CAUGHT
      Exception exception = mockError.getExchanges().get(0)
          .getProperty(Exchange.EXCEPTION_CAUGHT, Exception.class);
      assertThat(exception).isInstanceOf(ValidationException.class);
      assertThat(exception.getMessage()).contains("Invalid document");
    }
  }
}
```
